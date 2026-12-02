use std::{
    collections::VecDeque,
    future::Future,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

use crate::{
    audio, network,
    settings::{Result, SecretField, SecretUpdate, Secrets, Settings, Store},
    stage::{self, Frame},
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

#[derive(Default)]
struct Runtime {
    output: Option<stage::Running>,
    device: String,
    active: Option<Active>,
    sequence: u64,
    confirmed: bool,
    paused: bool,
    note: String,
    language_check: String,
    voice_check: String,
    language_sample: String,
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
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

struct Inner {
    store: Mutex<Store>,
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
}

#[derive(Serialize)]
struct Snapshot {
    version: &'static str,
    settings: Settings,
    secrets: Vec<SecretField>,
    recovery: Option<String>,
    backup: bool,
    stage_url: Option<String>,
    frame: Frame,
    active: Option<Action>,
    cancelling: bool,
    confirmed: bool,
    paused: bool,
    demo_complete: bool,
    note: String,
    language_check: String,
    voice_check: String,
    language_sample: String,
    log: Vec<Entry>,
}

impl Studio {
    fn open(directory: PathBuf) -> Result<Self> {
        let store = Store::open(directory)?;
        let frame = Frame {
            scene: store.settings().scene.clone(),
            ..Frame::default()
        };
        Ok(Self(Arc::new(Inner {
            store: Mutex::new(store),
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
            active: runtime.active.as_ref().map(|active| active.action),
            cancelling: runtime
                .active
                .as_ref()
                .is_some_and(|active| active.cancel.is_cancelled()),
            confirmed: runtime.confirmed,
            paused: runtime.paused,
            demo_complete: runtime.demo_complete,
            note: runtime.note.clone(),
            language_check: runtime.language_check.clone(),
            voice_check: runtime.voice_check.clone(),
            language_sample: runtime.language_sample.clone(),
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

    fn begin(&self, action: Action, approved: bool, text: &str) -> Result<Work> {
        let (settings, secrets, _) = self.saved()?;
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
        if matches!(action, Action::Speak | Action::PipelineTest)
            && (text.trim().is_empty() || text.chars().count() > 280)
        {
            return Err("请输入 1–280 个字符。".into());
        }
        if matches!(action, Action::LanguageTest | Action::PipelineTest)
            && secrets.get(SecretField::LanguageKey).is_none()
        {
            return Err("请先在「模型与声音」保存 DeepSeek API Key。".into());
        }
        if matches!(
            action,
            Action::VoiceTest | Action::PipelineTest | Action::Speak
        ) && (secrets.get(SecretField::VoiceKey).is_none() || settings.voice_id.is_empty())
        {
            return Err("请先保存 Fish Audio API Key 和已授权的音色 ID。".into());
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
        if action == Action::LanguageTest {
            runtime.language_sample.clear();
            runtime.language_check = "测试中…".into();
        }
        if action == Action::VoiceTest {
            runtime.voice_check = "测试中…".into();
        }
        runtime.push("info", format!("{}已开始。", action.title()));
        Ok(Work {
            identity,
            cancel,
            action,
            settings,
            secrets,
            device,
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
                    network::reply(
                        &work.settings,
                        &work.secrets,
                        "请用一句不超过十个字的中文打招呼。",
                    ),
                )
                .await?;
                return Ok(Some(reply));
            }
            action => {
                audio::check_device(&work.device)?;
                let spoken = match action {
                    Action::VoiceTest => "你好，这里是潮汐直播台。现在正在测试声音。".into(),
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
        self.clear_frame();
        let (level, message) = if work.cancel.is_cancelled() {
            ("info", "已停止，不会补播。".into())
        } else {
            match result {
                Ok(reply) => {
                    if let Some(reply) = reply {
                        runtime.language_sample = reply;
                    }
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
        if work.action == Action::LanguageTest {
            runtime.language_check = message.clone();
        }
        if work.action == Action::VoiceTest {
            runtime.voice_check = message.clone();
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
    let check_language = prior.network != settings.network
        || prior.language_model != settings.language_model
        || prior.persona != settings.persona
        || secrets.iter().any(|update| {
            matches!(
                update.field,
                SecretField::LanguageKey | SecretField::DefaultProxy | SecretField::LanguageProxy
            )
        });
    let check_voice = prior.network != settings.network
        || prior.voice_model != settings.voice_model
        || prior.voice_id != settings.voice_id
        || prior.output_device != settings.output_device
        || secrets.iter().any(|update| {
            matches!(
                update.field,
                SecretField::VoiceKey | SecretField::DefaultProxy | SecretField::VoiceProxy
            )
        });
    store.save(settings, secrets)?;
    if check_language {
        runtime.language_check.clear();
        runtime.language_sample.clear();
    }
    if check_voice {
        runtime.voice_check.clear();
    }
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
            "已保存；模型网络设置用于下一次请求。"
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
async fn start_action(
    studio: State<'_, Studio>,
    action: Action,
    approved: bool,
    text: String,
) -> Result<()> {
    let _transition = studio.0.transition.lock().await;
    let work = studio.begin(action, approved, &text)?;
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
    let audio_ready = audio::check_device(&settings.output_device);
    *studio.0.frame.lock().expect("studio frame") = Frame {
        scene: settings.scene.clone(),
        ..Frame::default()
    };
    let stage = stage::start(&app, settings.scene.port, token, studio.0.frame.clone()).await?;
    let mut runtime = studio.0.runtime.lock().expect("studio session");
    runtime.output = Some(stage);
    runtime.device = settings.output_device;
    runtime.confirmed = false;
    runtime.push("ok", "本机舞台已就绪。未验证平台开播，真实弹幕未接通。");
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
    runtime.language_sample.clear();
    runtime.language_check.clear();
    runtime.voice_check.clear();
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
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let home = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .ok_or("Windows 应用数据目录不可用")?
                .join("TideCueStudioNext");
            let studio = Studio::open(home).map_err(std::io::Error::other)?;
            app.manage(studio);
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(studio) = window.try_state::<Studio>()
            {
                studio.exit();
            }
        })
        .invoke_handler(tauri::generate_handler![
            studio_snapshot,
            save_settings,
            audio_devices,
            start_action,
            stop_action,
            prepare_stage,
            stop_stage,
            confirm_platform,
            set_pause,
            backup_config,
            restore_config,
            export_diagnostics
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

    #[test]
    fn rehearsal_is_exclusive_and_does_not_call_network() {
        let home = tempfile::tempdir().unwrap();
        let studio = Studio::open(home.path().into()).unwrap();
        assert!(studio.begin(Action::LanguageTest, false, "").is_err());
        assert!(studio.begin(Action::LanguageTest, true, "").is_err());
        let work = studio.begin(Action::Rehearsal, false, "").unwrap();
        assert!(studio.begin(Action::Rehearsal, false, "").is_err());
        studio.0.runtime.lock().unwrap().cancel();
        studio.finish(work, Err("模拟中断".into()));
        assert!(!studio.snapshot().demo_complete);
        assert!(studio.begin(Action::Rehearsal, false, "").is_ok());
    }

    #[tokio::test]
    async fn cancelled_work_does_not_start_a_provider_request() {
        let cancel = CancellationToken::new();
        cancel.cancel();
        let result =
            interrupt::<()>(&cancel, async { panic!("cancelled request was started") }).await;
        assert!(result.is_err());
    }
}
