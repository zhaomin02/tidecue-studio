use crate::windows::{hide, OwnedJob};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::Duration;

const MAX_MESSAGE: u64 = 16 * 1024 * 1024;
const OFFLINE: &str = "本地核心未响应，已停止自有组件；请重试或检查程序文件是否完整。";
const NO_CORE: &str = "未找到随包 Python 核心。请重新安装或完整解压，不要单独移动 exe。";

pub const COMMANDS: &[&str] = &[
    "snapshot", "check", "start", "stop", "confirm_platform", "pause", "speak", "simulate",
    "save_config", "save_stage", "import_commit", "background_read", "backup", "restore",
    "online_test", "test_audio", "source", "updates", "analytics", "serial_list", "serial_open", "serial_close", "serial_send",
    "copy_render", "copy_pause",
];

#[derive(Default)]
pub struct Host {
    core: Mutex<Option<Core>>,
}

struct Core {
    child: Child,
    job: OwnedJob,
    input: ChildStdin,
    output: mpsc::Receiver<Vec<u8>>,
    request_id: u64,
}

fn available_runtime(exe: &Path) -> Option<(PathBuf, PathBuf)> {
    let packaged = exe.parent()?.join("resources");
    if packaged.join("core/studio.py").is_file() && packaged.join("python/python.exe").is_file() {
        let python = packaged.join("python/python.exe");
        return Some((packaged, python));
    }
    #[cfg(debug_assertions)]
    {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent()?.to_path_buf();
        for relative in [".build/python/python.exe", ".venv/Scripts/python.exe"] {
            let python = root.join(relative);
            if python.is_file() && root.join("core/studio.py").is_file() {
                return Some((root, python));
            }
        }
    }
    None
}

fn decode_response(raw: &[u8], identifier: u64) -> Result<Result<Value, String>, String> {
    let result: Value = serde_json::from_slice(raw).map_err(|_| OFFLINE.to_string())?;
    if result["id"].as_u64() != Some(identifier) {
        return Err(OFFLINE.into());
    }
    match result["ok"].as_bool() {
        Some(true) => Ok(Ok(result["result"].clone())),
        Some(false) => Ok(Err(result["error"].as_str().unwrap_or("本地操作失败").to_owned())),
        None => Err(OFFLINE.into()),
    }
}

impl Core {
    fn open() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|_| NO_CORE)?;
        let (root, python) = available_runtime(&exe).ok_or(NO_CORE)?;
        let home = std::env::var_os("TIDECUE_HOME").map(PathBuf::from).or_else(|| {
            std::env::var_os("LOCALAPPDATA").map(|value| PathBuf::from(value).join("TideCueStudio"))
        }).ok_or("找不到 Windows 本地应用数据目录")?;
        std::fs::create_dir_all(&home).map_err(|_| "用户数据目录不可写")?;
        let job = OwnedJob::new().map_err(|_| "无法建立 Windows 进程托管")?;
        let mut command = Command::new(python);
        command.args(["-I", "-u", "-B", "-c", "import sys,runpy; sys.path.insert(0,sys.argv[1]); runpy.run_module('core.studio',run_name='__main__')"])
            .arg(&root).current_dir(&home)
            .env("TIDECUE_HOME", &home).env("TIDECUE_HOST_EXE", &exe).env("PYGAME_HIDE_SUPPORT_PROMPT", "1")
            .env_remove("PYTHONPATH").env_remove("PYTHONHOME")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        hide(&mut command);
        let mut child = command.spawn().map_err(|_| format!("{NO_CORE} 无法启动随包运行时。"))?;
        if job.assign(&child).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("无法托管本地核心；已停止，未启动其他组件。".into());
        }
        let input = child.stdin.take().ok_or(OFFLINE)?;
        let pipe = child.stdout.take().ok_or(OFFLINE)?;
        let (sender, output) = mpsc::sync_channel(2);
        thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            loop {
                let mut message = Vec::new();
                let Ok(count) = (&mut reader).take(MAX_MESSAGE + 1).read_until(b'\n', &mut message) else { break };
                if count == 0 || count as u64 > MAX_MESSAGE || sender.send(message).is_err() {
                    break;
                }
            }
        });
        let mut core = Self { child, job, input, output, request_id: 0 };
        if core.request("hello", json!({"protocol": 1}), Duration::from_secs(10))??["protocol"] != 1 {
            return Err("桌面应用与随包核心版本不匹配，请重新安装或完整解压。".into());
        }
        Ok(core)
    }

    fn request(&mut self, op: &str, payload: Value, timeout: Duration) -> Result<Result<Value, String>, String> {
        self.request_id += 1;
        let request = json!({"id": self.request_id, "op": op, "payload": payload});
        let bytes = serde_json::to_vec(&request).map_err(|_| OFFLINE.to_string())?;
        if bytes.len() as u64 + 1 > MAX_MESSAGE {
            return Ok(Err("本地请求超过大小限制".into()));
        }
        self.input.write_all(&bytes).and_then(|_| self.input.write_all(b"\n")).and_then(|_| self.input.flush()).map_err(|_| OFFLINE)?;
        let response = self.output.recv_timeout(timeout).map_err(|_| OFFLINE.to_string())?;
        decode_response(&response, self.request_id)
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        self.job.terminate();
        let _ = self.child.wait();
    }
}

impl Host {
    pub fn request(&self, op: &str, payload: Value) -> Result<Value, String> {
        let mut guard = self.core.lock().map_err(|_| OFFLINE.to_owned())?;
        if guard.is_none() {
            *guard = Some(Core::open()?);
        }
        let core = guard.as_mut().ok_or(OFFLINE)?;
        match core.request(op, payload, Duration::from_secs(18)) {
            Ok(value) => value,
            Err(error) => {
                *guard = None;
                Err(error)
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.core.lock() {
            if let Some(mut core) = guard.take() {
                let _ = core.request("shutdown", json!({}), Duration::from_secs(5));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn framing_rejects_out_of_order_or_malformed_responses() {
        assert!(decode_response(br#"{"id":2,"ok":true,"result":{}}"#, 1).is_err());
        assert!(decode_response(br#"{"id":1,"result":{}}"#, 1).is_err());
        assert!(decode_response(b"non-protocol startup output", 1).is_err());
        assert_eq!(decode_response(br#"{"id":1,"ok":true,"result":{"protocol":1}}"#, 1).unwrap().unwrap()["protocol"], 1);
    }
}
