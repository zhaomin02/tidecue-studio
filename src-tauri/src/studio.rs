use std::{
    collections::VecDeque,
    future::Future,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, ipc::Response};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

use crate::{
    audio, avatar, network,
    profiles::{LanguageProfile, VoiceProfile, valid_id},
    settings::{Network, Result, SecretUpdate, Secrets, Settings, Store},
    stage::{self, Frame},
    startup,
};

const RELEASE: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Rehearsal,
    LanguageTest,
    VoiceTest,
    PipelineTest,
    Speak,
}

impl Action {
    fn title(self) -> &'static str {
        match self {
            Self::Rehearsal => "离线试播",
            Self::LanguageTest => "测试语言模型",
            Self::VoiceTest => "测试语音模型",
            Self::PipelineTest => "互动联调（模拟输入）",
            Self::Speak => "人工播报",
        }
    }

    fn is_test(self) -> bool {
        matches!(self, Self::LanguageTest | Self::VoiceTest)
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ModelDraft {
    Language {
        profile: LanguageProfile,
        persona: String,
    },
    Voice {
        profile: VoiceProfile,
        output_device: String,
    },
}

#[derive(Deserialize)]
struct TestDraft {
    request_id: String,
    model: ModelDraft,
    network: Network,
    secrets: Vec<SecretUpdate>,
}

fn scoped_draft_secrets(
    saved: &Settings,
    credentials: &Secrets,
    draft: &Settings,
    service: network::Service,
    key: &str,
    updates: Vec<SecretUpdate>,
) -> Result<Secrets> {
    let (_, proxy_key) = network::effective(&draft.network, service);
    if updates
        .iter()
        .any(|update| update.field != key && update.field != proxy_key)
    {
        return Err("请求只能使用当前配置档和所选代理的凭据。".into());
    }
    credentials.reconcile(saved, draft, updates)
}

#[derive(Deserialize)]
struct LanguageModelListDraft {
    profile: LanguageProfile,
    network: Network,
    secrets: Vec<SecretUpdate>,
}

impl LanguageModelListDraft {
    fn prepare(self, saved: &Settings, credentials: &Secrets) -> Result<(Settings, Secrets)> {
        let mut profile = self.profile;
        match &mut profile.config {
            crate::profiles::LanguageConfig::ChatCompletions { model, .. } => model.clear(),
            _ => return Err("此服务未配置模型列表接口，请手动填写模型 ID。".into()),
        }
        profile.validate()?;
        let key = profile.key_field();
        let mut draft = saved.clone();
        draft.network = self.network;
        draft.active_language = profile.id.clone();
        draft.language_profiles = vec![profile];
        let credentials = scoped_draft_secrets(
            saved,
            credentials,
            &draft,
            network::Service::Language,
            &key,
            self.secrets,
        )?;
        Ok((draft, credentials))
    }
}

impl TestDraft {
    fn prepare(
        self,
        action: Action,
        saved: &Settings,
        credentials: &Secrets,
    ) -> Result<(Settings, Secrets, String)> {
        if !valid_id(&self.request_id) {
            return Err("测试请求标识无效。".into());
        }
        let mut settings = saved.clone();
        settings.network = self.network;
        let (service, key) = match self.model {
            ModelDraft::Language { profile, persona } if action == Action::LanguageTest => {
                profile.validate()?;
                let key = profile.key_field();
                settings.active_language = profile.id.clone();
                settings.language_profiles = vec![profile];
                settings.persona = persona;
                (network::Service::Language, key)
            }
            ModelDraft::Voice {
                profile,
                output_device,
            } if action == Action::VoiceTest => {
                profile.validate()?;
                let key = profile.key_field();
                settings.active_voice = profile.id.clone();
                settings.voice_profiles = vec![profile];
                settings.output_device = output_device;
                (network::Service::Voice, key)
            }
            _ => return Err("测试类型与配置档不匹配。".into()),
        };
        let secrets =
            scoped_draft_secrets(saved, credentials, &settings, service, &key, self.secrets)?;
        Ok((settings, secrets, self.request_id))
    }
}

struct Active {
    identity: u64,
    action: Action,
    cancel: CancellationToken,
}

#[derive(Clone, Serialize)]
struct Entry {
    elapsed: u64,
    level: &'static str,
    message: String,
}

#[derive(Clone, Serialize)]
struct TestResult {
    request_id: String,
    status: TestStatus,
    message: String,
    sample: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum TestStatus {
    Running,
    Passed,
    Failed,
    Stopped,
}

#[derive(Default)]
struct Runtime {
    output: Option<stage::Running>,
    device: String,
    active: Option<Active>,
    sequence: u64,
    confirmed: bool,
    paused: bool,
    note: String,
    language_test: Option<TestResult>,
    voice_test: Option<TestResult>,
    pipeline_sample: Option<String>,
    log: VecDeque<Entry>,
    demo_complete: bool,
}

impl Runtime {
    fn push(&mut self, level: &'static str, message: impl Into<String>) {
        self.note = message.into();
        if self.log.len() >= 40 {
            self.log.pop_front();
        }
        self.log.push_back(Entry {
            elapsed: timestamp(),
            level,
            message: self.note.clone(),
        });
    }

    fn cancel(&self) {
        if let Some(active) = &self.active {
            active.cancel.cancel();
        }
    }

    fn record_test(&mut self, action: Action, result: TestResult) {
        match action {
            Action::LanguageTest => self.language_test = Some(result),
            Action::VoiceTest => self.voice_test = Some(result),
            _ => {}
        }
    }
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

struct Inner {
    store: Mutex<Store>,
    avatars: Mutex<avatar::Library>,
    runtime: Mutex<Runtime>,
    frame: Arc<Mutex<Frame>>,
    transition: tokio::sync::Mutex<()>,
}

#[derive(Clone)]
struct Studio(Arc<Inner>);

struct Work {
    identity: u64,
    cancel: CancellationToken,
    action: Action,
    settings: Settings,
    secrets: Secrets,
    device: String,
    test_request: Option<String>,
}

#[derive(Serialize)]
struct Snapshot {
    version: &'static str,
    settings: Settings,
    secrets: Vec<String>,
    recovery: Option<String>,
    backup: bool,
    stage_url: Option<String>,
    frame: Frame,
    avatars: avatar::Catalog,
    active: Option<Action>,
    cancelling: bool,
    confirmed: bool,
    paused: bool,
    demo_complete: bool,
    note: String,
    language_test: Option<TestResult>,
    voice_test: Option<TestResult>,
    pipeline_sample: Option<String>,
    log: Vec<Entry>,
}

impl Studio {
    fn open(directory: PathBuf) -> Result<Self> {
        let store = Store::open(directory)?;
        let avatars = avatar::Library::open(store.directory());
        let frame = Frame {
            scene: store.settings().scene.clone(),
            ..Frame::default()
        };
        Ok(Self(Arc::new(Inner {
            store: Mutex::new(store),
            avatars: Mutex::new(avatars),
            runtime: Mutex::new(Runtime::default()),
            frame: Arc::new(Mutex::new(frame)),
            transition: tokio::sync::Mutex::new(()),
        })))
    }

    fn snapshot(&self) -> Snapshot {
        let store = self.0.store.lock().expect("studio data");
        let runtime = self.0.runtime.lock().expect("studio session");
        Snapshot {
            version: RELEASE,
            settings: store.settings().clone(),
            secrets: store.secrets().fields(),
            recovery: store.recovery.clone(),
            backup: store.has_backup(),
            stage_url: runtime.output.as_ref().map(|output| output.url.clone()),
            frame: self.0.frame.lock().expect("studio frame").clone(),
            avatars: self.0.avatars.lock().expect("avatar library").catalog(),
            active: runtime.active.as_ref().map(|active| active.action),
            cancelling: runtime
                .active
                .as_ref()
                .is_some_and(|active| active.cancel.is_cancelled()),
            confirmed: runtime.confirmed,
            paused: runtime.paused,
            demo_complete: runtime.demo_complete,
            note: runtime.note.clone(),
            language_test: runtime.language_test.clone(),
            voice_test: runtime.voice_test.clone(),
            pipeline_sample: runtime.pipeline_sample.clone(),
            log: runtime.log.iter().cloned().collect(),
        }
    }

    fn saved(&self) -> Result<(Settings, Secrets, String)> {
        let store = self.0.store.lock().expect("studio data");
        if let Some(recovery) = &store.recovery {
            return Err(recovery.clone());
        }
        Ok((
            store.settings().clone(),
            store.secrets().clone(),
            store.stage_token().into(),
        ))
    }

    fn begin(
        &self,
        action: Action,
        approved: bool,
        text: &str,
        test: Option<TestDraft>,
    ) -> Result<Work> {
        let (saved, credentials, _) = self.saved()?;
        let mut runtime = self.0.runtime.lock().expect("studio session");
        if runtime.active.is_some() {
            return Err("请等待当前操作完成，或先停止当前操作。".into());
        }
        if !matches!(action, Action::Rehearsal) && !approved {
            return Err("请先确认联网请求和可能产生的费用。".into());
        }
        if runtime.output.is_some()
            && matches!(
                action,
                Action::Rehearsal | Action::VoiceTest | Action::PipelineTest
            )
        {
            return Err("请先停止 OBS 舞台和直播伴侣的声音采集，再播放测试音。".into());
        }
        if action == Action::Speak && runtime.output.is_none() {
            return Err("请先准备本机舞台。".into());
        }
        if action == Action::PipelineTest && runtime.paused {
            return Err("模拟互动已暂停，可先恢复。".into());
        }
        if action != Action::Rehearsal && (text.trim().is_empty() || text.chars().count() > 280) {
            return Err("请输入 1–280 个字符。".into());
        }
        let (settings, secrets, test_request) = match test {
            Some(test) if action.is_test() => {
                let (settings, secrets, request_id) = test.prepare(action, &saved, &credentials)?;
                (settings, secrets, Some(request_id))
            }
            None if !action.is_test() => (saved, credentials, None),
            _ => return Err("请从对应配置档发起测试。".into()),
        };
        if matches!(action, Action::LanguageTest | Action::PipelineTest) {
            network::language_target(&settings, &secrets)?;
        }
        if matches!(
            action,
            Action::VoiceTest | Action::PipelineTest | Action::Speak
        ) {
            network::voice_target(&settings, &secrets)?;
        }
        runtime.sequence += 1;
        let identity = runtime.sequence;
        let cancel = CancellationToken::new();
        let device = if runtime.output.is_some() {
            runtime.device.clone()
        } else {
            settings.output_device.clone()
        };
        runtime.active = Some(Active {
            identity,
            action,
            cancel: cancel.clone(),
        });
        if let Some(request_id) = &test_request {
            runtime.record_test(
                action,
                TestResult {
                    request_id: request_id.clone(),
                    status: TestStatus::Running,
                    message: "测试中…".into(),
                    sample: None,
                },
            );
        }
        if action == Action::PipelineTest {
            runtime.pipeline_sample = None;
        }
        runtime.push("info", format!("{}已开始。", action.title()));
        Ok(Work {
            identity,
            cancel,
            action,
            settings,
            secrets,
            device,
            test_request,
        })
    }

    async fn playback(&self, work: &Work, clip: audio::Clip) -> Result<()> {
        let frame = self.0.frame.clone();
        let device = work.device.clone();
        let cancel = work.cancel.clone();
        tokio::task::spawn_blocking(move || {
            audio::play(clip, &device, cancel, move |subtitle, mouth| {
                let mut frame = frame.lock().expect("studio frame");
                frame.subtitle = subtitle.into();
                frame.mouth = mouth;
            })
        })
        .await
        .map_err(|_| "播放任务中断。")?
    }

    async fn perform(&self, work: &Work, text: &str) -> Result<Option<String>> {
        match work.action {
            Action::Rehearsal => self.playback(work, audio::demo()).await?,
            Action::LanguageTest => {
                let reply = interrupt(
                    &work.cancel,
                    network::reply(&work.settings, &work.secrets, text),
                )
                .await?;
                return Ok(Some(reply));
            }
            action => {
                audio::check_device(&work.device)?;
                let spoken = match action {
                    Action::PipelineTest => {
                        interrupt(
                            &work.cancel,
                            network::reply(&work.settings, &work.secrets, text),
                        )
                        .await?
                    }
                    _ => text.to_string(),
                };
                let bytes = interrupt(
                    &work.cancel,
                    network::synthesize(&work.settings, &work.secrets, &spoken),
                )
                .await?;
                self.playback(work, audio::from_wav(bytes, &spoken)?)
                    .await?;
                if action == Action::PipelineTest {
                    return Ok(Some(spoken));
                }
            }
        }
        Ok(None)
    }

    fn finish(&self, work: Work, result: Result<Option<String>>) {
        let mut runtime = self.0.runtime.lock().expect("studio session");
        if runtime
            .active
            .as_ref()
            .is_none_or(|active| active.identity != work.identity)
        {
            return;
        }
        runtime.active = None;
        if work.action != Action::LanguageTest {
            self.clear_frame();
        }
        let mut sample = None;
        let (level, message) = if work.cancel.is_cancelled() {
            ("info", "已停止，不会补播。".into())
        } else {
            match result {
                Ok(reply) => {
                    sample = reply;
                    if work.action == Action::Rehearsal {
                        runtime.demo_complete = true;
                    }
                    (
                        "ok",
                        match work.action {
                            Action::LanguageTest => "语言模型返回了有效文本。",
                            Action::VoiceTest => "语音已生成并完成本机播放。",
                            Action::Rehearsal => "试播完成 · 测试音、字幕和口型均来自本机。",
                            Action::PipelineTest => {
                                "模拟输入已完成语言回复和语音播放，不计作真实弹幕。"
                            }
                            Action::Speak => "人工播报完成。",
                        }
                        .into(),
                    )
                }
                Err(error) => ("error", error),
            }
        };
        if let Some(request_id) = work.test_request {
            runtime.record_test(
                work.action,
                TestResult {
                    request_id,
                    status: match level {
                        "ok" => TestStatus::Passed,
                        "error" => TestStatus::Failed,
                        _ => TestStatus::Stopped,
                    },
                    message: message.clone(),
                    sample,
                },
            );
        } else if work.action == Action::PipelineTest {
            runtime.pipeline_sample = sample;
        }
        if work.action == Action::PipelineTest && level == "error" {
            runtime.paused = true;
        }
        runtime.push(level, message);
    }

    fn clear_frame(&self) {
        let mut frame = self.0.frame.lock().expect("studio frame");
        frame.subtitle.clear();
        frame.mouth = 0.0;
    }

    fn exit(&self) {
        let mut runtime = self.0.runtime.lock().expect("studio session");
        runtime.cancel();
        runtime.output.take();
    }
}

async fn interrupt<Value>(
    cancel: &CancellationToken,
    request: impl Future<Output = Result<Value>>,
) -> Result<Value> {
    tokio::select! { biased; _ = cancel.cancelled() => Err("操作已停止。".into()), result = request => result }
}

#[tauri::command]
fn studio_snapshot(studio: State<'_, Studio>) -> Snapshot {
    studio.snapshot()
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum AvatarFile {
    Model,
    Core,
}

#[tauri::command]
async fn import_avatar_file(app: AppHandle, studio: State<'_, Studio>, kind: AvatarFile) -> Result<bool> {
    let (label, extension) = match kind {
        AvatarFile::Model => ("Live2D 模型入口（.model3.json）", "json"),
        AvatarFile::Core => ("Live2D Cubism Core（.js）", "js"),
    };
    let file = tokio::task::spawn_blocking(move || app.dialog().file().set_title(label)
        .add_filter(label, &[extension]).blocking_pick_file()).await.map_err(|_| "文件选择被中断。")?;
    let Some(file) = file else { return Ok(false); };
    let path = file.into_path().map_err(|_| "请选择一个本地文件。")?;
    let _transition = studio.0.transition.lock().await;
    {
        let runtime = studio.0.runtime.lock().expect("studio session");
        if runtime.output.is_some() || runtime.active.is_some() {
            return Err("请先停止本机舞台和试听，再管理角色。".into());
        }
    }
    let studio = studio.inner().clone();
    tokio::task::spawn_blocking(move || {
        let mut library = studio.0.avatars.lock().expect("avatar library");
        match kind {
            AvatarFile::Model => library.import(&path)?,
            AvatarFile::Core => library.install_core(&path)?,
        }
        Ok(true)
    }).await.map_err(|_| "导入本机文件被中断。")?
}

#[tauri::command]
async fn remove_avatar(studio: State<'_, Studio>, id: String) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let store = studio.0.store.lock().expect("studio data");
    let runtime = studio.0.runtime.lock().expect("studio session");
    if runtime.output.is_some() || runtime.active.is_some() {
        return Err("请先停止本机舞台和试听，再管理角色。".into());
    }
    if store.settings().scene.avatar.as_deref() == Some(id.as_str()) {
        return Err("请先切换到另一个角色并保存，再移除当前角色。".into());
    }
    studio.0.avatars.lock().expect("avatar library").remove(&id)
}

async fn load_avatar(studio: Studio, id: String) -> Result<Vec<u8>> {
    tokio::task::spawn_blocking(move || studio.0.avatars.lock().expect("avatar library").payload(&id))
        .await.map_err(|_| "读取本机角色被中断。")?
}

#[tauri::command]
async fn avatar_payload(studio: State<'_, Studio>, id: String) -> Result<Response> {
    load_avatar(studio.inner().clone(), id).await.map(Response::new)
}

#[tauri::command]
async fn save_settings(
    studio: State<'_, Studio>,
    settings: Settings,
    secrets: Vec<SecretUpdate>,
) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let mut store = studio.0.store.lock().expect("studio data");
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    if runtime.active.is_some() {
        return Err("请在当前操作结束后保存。".into());
    }
    let prior = store.settings().clone();
    if prior.scene.avatar != settings.scene.avatar
        && let Some(id) = &settings.scene.avatar
        && !studio.0.avatars.lock().expect("avatar library").contains(id)
    {
        return Err("要启用的角色不在本机角色库中。".into());
    }
    store.save(settings, secrets)?;
    runtime.pipeline_sample = None;
    let scene_changed = prior.scene != store.settings().scene
        || prior.output_device != store.settings().output_device;
    let output = runtime.output.is_some();
    if !output {
        studio.0.frame.lock().expect("studio frame").scene = store.settings().scene.clone();
    }
    runtime.push(
        "ok",
        if output && scene_changed {
            "已保存；舞台和设备将在下次准备时应用。"
        } else {
            "已保存；启用档和模型网络设置用于下一次请求。"
        },
    );
    Ok(())
}

#[tauri::command]
async fn audio_devices() -> Result<Vec<String>> {
    tokio::task::spawn_blocking(audio::devices)
        .await
        .map_err(|_| "无法读取声卡。")?
}

#[tauri::command]
async fn list_language_models(
    studio: State<'_, Studio>,
    draft: LanguageModelListDraft,
) -> Result<Vec<String>> {
    let (saved, credentials, _) = studio.saved()?;
    let (settings, secrets) = draft.prepare(&saved, &credentials)?;
    network::list_language_models(&settings, &secrets).await
}

#[tauri::command]
async fn start_action(
    studio: State<'_, Studio>,
    action: Action,
    approved: bool,
    text: String,
    test: Option<TestDraft>,
) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let work = studio.begin(action, approved, &text, test)?;
    let studio = studio.inner().clone();
    tauri::async_runtime::spawn(async move {
        let result = studio.perform(&work, text.trim()).await;
        studio.finish(work, result);
    });
    Ok(())
}

#[tauri::command]
fn stop_action(studio: State<'_, Studio>) {
    studio.0.runtime.lock().expect("studio session").cancel();
}

#[tauri::command]
async fn prepare_stage(app: AppHandle, studio: State<'_, Studio>) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    {
        let runtime = studio.0.runtime.lock().expect("studio session");
        if runtime.output.is_some() {
            return Ok(());
        }
        if runtime.active.is_some() {
            return Err("请先停止试播或等待测试完成。".into());
        }
    }
    let (settings, _, token) = studio.saved()?;
    let avatar = match &settings.scene.avatar {
        Some(id) => load_avatar(studio.inner().clone(), id.clone()).await.ok(),
        None => None,
    };
    let avatar_missing = settings.scene.avatar.is_some() && avatar.is_none();
    let audio_ready = audio::check_device(&settings.output_device);
    *studio.0.frame.lock().expect("studio frame") = Frame {
        scene: settings.scene.clone(),
        ..Frame::default()
    };
    let stage = stage::start(&app, settings.scene.port, token, studio.0.frame.clone(), avatar).await?;
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    runtime.output = Some(stage);
    runtime.device = settings.output_device;
    runtime.confirmed = false;
    runtime.push("ok", "本机舞台已就绪。未验证平台开播，真实弹幕未接通。");
    if avatar_missing {
        runtime.push("error", "本机 Live2D 角色或渲染组件不可用；舞台使用月汐鳐。");
    }
    if let Err(audio_error) = audio_ready {
        runtime.push("error", format!("仅画面已就绪：{audio_error}"));
    }
    Ok(())
}

#[tauri::command]
async fn stop_stage(studio: State<'_, Studio>) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let output = {
        let mut runtime = studio.0.runtime.lock().expect("studio session");
        runtime.cancel();
        runtime.confirmed = false;
        runtime.output.take()
    };
    if let Some(output) = output {
        output.stop().await;
    }
    studio.clear_frame();
    let scene = studio
        .0
        .store
        .lock()
        .expect("studio data")
        .settings()
        .scene
        .clone();
    studio.0.frame.lock().expect("studio frame").scene = scene;
    studio
        .0
        .runtime
        .lock()
        .expect("studio session")
        .push("info", "本机舞台已停止，未操作 OBS 或直播伴侣。");
    Ok(())
}

#[tauri::command]
fn confirm_platform(studio: State<'_, Studio>, confirmed: bool) -> Result<()> {
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    if runtime.output.is_none() {
        return Err("本机舞台尚未启动。".into());
    }
    runtime.confirmed = confirmed;
    runtime.push(
        "info",
        if confirmed {
            "已记录你的开播确认；不是平台验证。"
        } else {
            "已清除人工开播确认。"
        },
    );
    Ok(())
}

#[tauri::command]
fn set_pause(studio: State<'_, Studio>, paused: bool) {
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    runtime.paused = paused;
    if paused
        && runtime
            .active
            .as_ref()
            .is_some_and(|active| active.action == Action::PipelineTest)
    {
        runtime.cancel();
    }
    runtime.push(
        "info",
        if paused {
            "模拟互动已暂停；人工播报不受影响。"
        } else {
            "模拟互动已恢复。"
        },
    );
}

#[tauri::command]
fn backup_config(studio: State<'_, Studio>) -> Result<()> {
    studio.0.store.lock().expect("studio data").backup()?;
    studio
        .0
        .runtime
        .lock()
        .expect("studio session")
        .push("ok", "已备份本机设置，仅当前 Windows 用户可解密凭据。");
    Ok(())
}

#[tauri::command]
async fn restore_config(studio: State<'_, Studio>) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let mut store = studio.0.store.lock().expect("studio data");
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    if runtime.active.is_some() || runtime.output.is_some() {
        return Err("请先停止本机舞台和测试。".into());
    }
    store.restore()?;
    studio.0.frame.lock().expect("studio frame").scene = store.settings().scene.clone();
    runtime.language_test = None;
    runtime.voice_test = None;
    runtime.pipeline_sample = None;
    runtime.push("ok", "已恢复此版本的备份。");
    Ok(())
}

#[tauri::command]
async fn export_diagnostics(app: AppHandle, studio: State<'_, Studio>) -> Result<bool> {
    let (mode, stage_ready, levels) = {
        let snapshot = studio.snapshot();
        let mode = |rule: &crate::settings::ProxyRule| match rule {
            crate::settings::ProxyRule::System => "system",
            crate::settings::ProxyRule::Direct => "direct",
            crate::settings::ProxyRule::Manual { .. } => "manual",
        };
        let shared = &snapshot.settings.network;
        let mode = [
            mode(&shared.default),
            mode(shared.language.as_ref().unwrap_or(&shared.default)),
            mode(shared.voice.as_ref().unwrap_or(&shared.default)),
        ];
        (
            mode,
            snapshot.stage_url.is_some(),
            snapshot
                .log
                .iter()
                .map(|entry| (entry.elapsed, entry.level))
                .collect::<Vec<_>>(),
        )
    };
    let path = studio
        .0
        .store
        .lock()
        .expect("studio data")
        .directory()
        .to_path_buf();
    tokio::task::spawn_blocking(move || {
        let Some(file) = app.dialog().file().set_directory(path).set_file_name("TideCue-Diagnostics.json").add_filter("JSON", &["json"])
            .blocking_save_file() else { return Ok(false); };
        let file = file.into_path().map_err(|_| "请选择一个本地文件。")?;
        let document = serde_json::json!({ "version": RELEASE, "stageReady": stage_ready, "chatSource": "not_authorized",
            "proxyModes": { "default": mode[0], "language": mode[1], "voice": mode[2] }, "eventLevels": levels });
        std::fs::write(file, serde_json::to_vec_pretty(&document).map_err(|_| "诊断编码失败。")?).map_err(|_| "诊断文件未写入。")?;
        Ok(true)
    }).await.map_err(|_| "诊断导出被中断。")?
}

fn init_error(detail: &str) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW};
        let title: Vec<u16> = "潮汐直播台无法启动".encode_utf16().chain([0]).collect();
        let text: Vec<u16> = detail.encode_utf16().chain([0]).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_ICONERROR,
            );
        }
    }
    #[cfg(not(windows))]
    eprintln!("{detail}");
}

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| startup::activate(app)))
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol(startup::SCHEME, |context, request| {
            startup::asset(context.webview_label(), &request)
        })
        .setup(|app| {
            let home = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .ok_or("Windows 应用数据目录不可用")?
                .join("TideCueStudioNext");
            let studio = Studio::open(home).map_err(std::io::Error::other)?;
            app.manage(studio);
            startup::launch(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == startup::LABEL
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                window.app_handle().exit(0);
            }
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(studio) = window.try_state::<Studio>()
            {
                studio.exit();
            }
        })
        .invoke_handler(tauri::generate_handler![
            studio_snapshot,
            save_settings,
            audio_devices,
            list_language_models,
            start_action,
            stop_action,
            prepare_stage,
            stop_stage,
            confirm_platform,
            set_pause,
            backup_config,
            restore_config,
            export_diagnostics,
            import_avatar_file,
            remove_avatar,
            avatar_payload
        ])
        .run(tauri::generate_context!());
    if result.is_err() {
        init_error(
            "请检查 Microsoft Edge WebView2 Runtime 是否已安装、当前 Windows 用户的应用数据目录是否可写，再完整解压或重装应用。缺少 WebView2 时，请从微软官方安装 Evergreen Standalone x64。",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        profiles::{ChatConnection, LanguageConfig},
        settings::ProxyRule,
    };
    use axum::{
        Json, Router,
        http::{HeaderMap, header},
        routing::{get, post},
    };
    use serde_json::{Value, json};

    #[test]
    fn rehearsal_is_exclusive_and_does_not_call_network() {
        let home = tempfile::tempdir().unwrap();
        let studio = Studio::open(home.path().into()).unwrap();
        assert!(
            studio
                .begin(Action::LanguageTest, false, "你好", None)
                .is_err()
        );
        assert!(
            studio
                .begin(Action::LanguageTest, true, "你好", None)
                .is_err()
        );
        let work = studio.begin(Action::Rehearsal, false, "", None).unwrap();
        assert!(studio.begin(Action::Rehearsal, false, "", None).is_err());
        studio.0.runtime.lock().unwrap().cancel();
        studio.finish(work, Err("模拟中断".into()));
        assert!(!studio.snapshot().demo_complete);
        assert!(studio.begin(Action::Rehearsal, false, "", None).is_ok());
    }

    #[tokio::test]
    async fn cancelled_work_does_not_start_a_provider_request() {
        let cancel = CancellationToken::new();
        cancel.cancel();
        let result =
            interrupt::<()>(&cancel, async { panic!("cancelled request was started") }).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn catalog_uses_draft_credentials_and_does_not_change_saved_settings() {
        let home = tempfile::tempdir().unwrap();
        let studio = Studio::open(home.path().into()).unwrap();
        let path = home.path().join("settings.json");
        let original = std::fs::read(&path).unwrap();
        let (saved, _, _) = studio.saved().unwrap();
        let mut profile = saved.language().unwrap().clone();
        let key = profile.key_field();
        let credentials = Secrets::default()
            .reconcile(
                &saved,
                &saved,
                vec![SecretUpdate {
                    field: key.clone(),
                    value: Some("saved-key".into()),
                }],
            )
            .unwrap();
        let same = LanguageModelListDraft {
            profile: profile.clone(),
            network: saved.network.clone(),
            secrets: vec![],
        };
        let (_, same_credentials) = same.prepare(&saved, &credentials).unwrap();
        assert_eq!(same_credentials.get(&key), Some("saved-key"));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/tenant/v1", listener.local_addr().unwrap());
        profile.config = LanguageConfig::ChatCompletions {
            connection: ChatConnection::Deepseek { base_url },
            model: String::new(),
        };
        let network = Network {
            language: Some(ProxyRule::Direct),
            ..saved.network.clone()
        };
        let draft = |secrets| LanguageModelListDraft {
            profile: profile.clone(),
            network: network.clone(),
            secrets,
        };
        let (_, changed_credentials) = draft(vec![]).prepare(&saved, &credentials).unwrap();
        assert!(changed_credentials.get(&key).is_none());
        assert!(
            draft(vec![SecretUpdate {
                field: saved.voice().unwrap().key_field(),
                value: Some("wrong-role-key".into()),
            }])
            .prepare(&saved, &credentials)
            .is_err()
        );

        let server = tokio::spawn(async move {
            let app = Router::new().route(
                "/tenant/v1/models",
                get(async |headers: HeaderMap| {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer draft-key");
                    Json(json!({"data": [{"id": "fixture-model"}]}))
                }),
            );
            axum::serve(listener, app).await.unwrap();
        });
        let (settings, secrets) = draft(vec![SecretUpdate {
            field: key.clone(),
            value: Some("draft-key".into()),
        }])
        .prepare(&saved, &credentials)
        .unwrap();
        assert_eq!(
            network::list_language_models(&settings, &secrets)
                .await
                .unwrap(),
            ["fixture-model"]
        );
        assert_eq!(credentials.get(&key), Some("saved-key"));
        assert_eq!(studio.saved().unwrap().0, saved);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        server.abort();
    }

    #[tokio::test]
    async fn draft_test_uses_the_confirmed_profile_without_saving_or_enabling_it() {
        let home = tempfile::tempdir().unwrap();
        let studio = Studio::open(home.path().into()).unwrap();
        let settings_path = home.path().join("settings.json");
        let original = std::fs::read(&settings_path).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        let request_id = uuid::Uuid::new_v4().to_string();
        let id = uuid::Uuid::new_v4().to_string();
        let server = tokio::spawn(async move {
            let app = Router::new().route("/v1/responses", post(async |Json(body): Json<Value>| {
                assert_eq!(body["model"], "fixture-draft");
                assert_eq!(body["instructions"], "未保存人设");
                assert_eq!(body["input"], "测试草稿");
                Json(json!({"status": "completed", "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "测试完成"}]}]}))
            }));
            axum::serve(listener, app).await.unwrap();
        });
        let configured_draft = || TestDraft {
            request_id: request_id.clone(),
            model: ModelDraft::Language {
                profile: LanguageProfile {
                    id: id.clone(),
                    name: "我的草稿".into(),
                    config: LanguageConfig::Responses {
                        base_url: base_url.clone(),
                        model: "fixture-draft".into(),
                    },
                },
                persona: "未保存人设".into(),
            },
            network: Network {
                language: Some(ProxyRule::Direct),
                ..Network::default()
            },
            secrets: vec![SecretUpdate {
                field: format!("language:{id}"),
                value: Some("fixture-draft-key".into()),
            }],
        };
        assert!(
            studio
                .begin(
                    Action::LanguageTest,
                    false,
                    "测试草稿",
                    Some(configured_draft())
                )
                .is_err()
        );
        assert!(
            studio
                .begin(
                    Action::PipelineTest,
                    true,
                    "测试草稿",
                    Some(configured_draft())
                )
                .is_err()
        );
        let work = studio
            .begin(
                Action::LanguageTest,
                true,
                "测试草稿",
                Some(configured_draft()),
            )
            .unwrap();
        assert_eq!(
            studio.snapshot().language_test.unwrap().status,
            TestStatus::Running
        );
        assert!(
            studio
                .begin(
                    Action::LanguageTest,
                    true,
                    "重复点击",
                    Some(configured_draft())
                )
                .is_err()
        );
        let result = studio.perform(&work, "测试草稿").await;
        studio.finish(work, result);
        let snapshot = studio.snapshot();
        let check = snapshot.language_test.unwrap();
        assert_eq!(check.request_id, request_id);
        assert_eq!(check.status, TestStatus::Passed);
        assert_eq!(check.sample.as_deref(), Some("测试完成"));
        assert_eq!(snapshot.settings, Settings::default());
        assert!(snapshot.secrets.is_empty());
        assert_eq!(std::fs::read(settings_path).unwrap(), original);
        assert!(!home.path().join("previous.json").exists());
        let work = studio
            .begin(
                Action::LanguageTest,
                true,
                "等会儿取消",
                Some(configured_draft()),
            )
            .unwrap();
        studio.0.runtime.lock().unwrap().cancel();
        let result = studio.perform(&work, "等会儿取消").await;
        studio.finish(work, result);
        let check = studio.snapshot().language_test.unwrap();
        assert_eq!(check.status, TestStatus::Stopped);
        assert!(check.sample.is_none());
        server.abort();
    }
}
