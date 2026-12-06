use std::collections::BTreeSet;

use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, RequestBuilder, header::HeaderValue};
use serde_json::{Value, json};
use url::Url;

use crate::{
    profiles::{AnthropicAuth, ChatConnection, LanguageConfig, VoiceConfig, valid_model_id},
    settings::Result,
};

pub const MAX_AUDIO_BYTES: usize = 16 * 1024 * 1024;
const MAX_SSE_BYTES: usize = 24 * 1024 * 1024;
const STREAM_ERROR: &str = "百炼 CosyVoice 返回了无效或不完整的合成事件。";

pub fn language_request(
    client: &Client,
    endpoint: Url,
    config: &LanguageConfig,
    key: Option<&str>,
    persona: &str,
    text: &str,
) -> Result<RequestBuilder> {
    let mut request = client.post(endpoint);
    match config {
        LanguageConfig::ChatCompletions { connection, model } => {
            let role = if matches!(connection, ChatConnection::Openai { .. }) {
                "developer"
            } else {
                "system"
            };
            let mut body = json!({
                "model": model,
                "messages": [{ "role": role, "content": persona }, { "role": "user", "content": text }],
                "stream": false,
            });
            match connection {
                ChatConnection::Openai { .. } => {
                    body["max_completion_tokens"] = json!(1024);
                    body["store"] = json!(false);
                }
                ChatConnection::Compatible { .. } => body["max_tokens"] = json!(256),
                ChatConnection::Deepseek { .. } => {
                    body["max_tokens"] = json!(256);
                    body["thinking"] = json!({ "type": "disabled" });
                }
                ChatConnection::Zhipu { .. } => {
                    body["max_tokens"] = json!(2048);
                    if matches!(model.as_str(), "glm-5.3" | "glm-5.4") {
                        body["reasoning_effort"] = json!("low");
                    }
                }
            }
            if let Some(key) = key {
                request = request.bearer_auth(key);
            }
            Ok(request.json(&body))
        }
        LanguageConfig::Responses { model, .. } => {
            if let Some(key) = key {
                request = request.bearer_auth(key);
            }
            Ok(request.json(&json!({
                "model": model, "instructions": persona, "input": text,
                "stream": false, "store": false, "max_output_tokens": 1024,
            })))
        }
        LanguageConfig::AnthropicMessages {
            model,
            version,
            auth,
            ..
        } => {
            request = request.header("anthropic-version", version.header());
            if let Some(key) = key {
                request = match auth {
                    AnthropicAuth::Bearer => request.bearer_auth(key),
                    AnthropicAuth::ApiKey => {
                        let mut value =
                            HeaderValue::from_str(key).map_err(|_| "API 密钥格式无效。")?;
                        value.set_sensitive(true);
                        request.header("x-api-key", value)
                    }
                };
            }
            Ok(request.json(&json!({
                "model": model, "system": persona, "messages": [{ "role": "user", "content": text }],
                "stream": false, "max_tokens": 1024,
            })))
        }
    }
}

pub fn model_ids(bytes: &[u8], credentials: [Option<&str>; 2]) -> Result<Vec<String>> {
    let invalid = "模型列表格式无法读取，可以手动填写模型 ID。";
    let response: Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
    if response.get("error").is_some_and(|error| !error.is_null()) {
        return Err(invalid.into());
    }
    let models = response["data"].as_array().ok_or(invalid)?;
    Ok(models
        .iter()
        .filter_map(|item| item["id"].as_str())
        .filter(|id| {
            valid_model_id(id) && !credentials.iter().flatten().any(|key| id.contains(*key))
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(str::to_owned)
        .collect())
}

pub fn language_reply(config: &LanguageConfig, bytes: &[u8], key: Option<&str>) -> Result<String> {
    let invalid = "语言服务返回的内容无法读取，请检查 API 基础地址和协议。";
    let response: Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
    if response.get("error").is_some_and(|error| !error.is_null()) || response["type"] == "error" {
        return Err(invalid.into());
    }
    let text = match config {
        LanguageConfig::ChatCompletions { .. } => {
            response["choices"].as_array().ok_or(invalid)?;
            response["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        }
        LanguageConfig::AnthropicMessages { .. } => {
            let blocks = response["content"].as_array().ok_or(invalid)?;
            if matches!(
                response["stop_reason"].as_str(),
                Some("tool_use" | "pause_turn" | "refusal")
            ) {
                return Err("Anthropic Messages 未完成普通文本回复。".into());
            }
            blocks
                .iter()
                .filter(|block| block["type"] == "text")
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        }
        LanguageConfig::Responses { .. } => {
            if response["status"] != "completed" {
                return Err("OpenAI Responses 未完成文本回复，请检查模型或输出限制。".into());
            }
            response["output"]
                .as_array()
                .ok_or(invalid)?
                .iter()
                .filter(|item| item["type"] == "message" && item["role"] == "assistant")
                .filter_map(|item| item["content"].as_array())
                .flatten()
                .filter(|block| block["type"] == "output_text")
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        }
    };
    let text = match key.filter(|key| !key.is_empty()) {
        Some(key) => text.replace(key, "[已隐藏凭据]"),
        None => text,
    };
    let reply: String = text
        .trim()
        .chars()
        .filter(|character| !character.is_control() || *character == '\n')
        .take(280)
        .collect();
    if reply.trim().is_empty() {
        return Err("语言模型没有返回有效文本。".into());
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_only_expected_nonempty_text_and_redacts_echoed_key() {
        let config = LanguageConfig::Responses {
            base_url: "https://example.com/v1".into(),
            model: "fixture".into(),
        };
        let reply = json!({ "status": "completed", "output": [
            { "type": "reasoning", "summary": "思考不朗读" },
            { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "问候 fixture-key" }] },
        ] });
        assert_eq!(
            language_reply(
                &config,
                &serde_json::to_vec(&reply).unwrap(),
                Some("fixture-key")
            )
            .unwrap(),
            "问候 [已隐藏凭据]"
        );
        for response in [
            json!({ "choices": [{ "message": { "content": "错协议" } }] }),
            json!({ "status": "incomplete", "output": reply["output"] }),
            json!({ "status": "completed", "output": [{ "type": "function_call" }] }),
            json!({ "status": "completed", "output": [{ "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "\u{0000} " }] }] }),
        ] {
            assert!(
                language_reply(&config, &serde_json::to_vec(&response).unwrap(), None).is_err()
            );
        }
    }

    #[test]
    fn cosvoice_uses_sse_and_fish_retains_the_wav_contract() {
        let client = Client::new();
        let cosy = VoiceConfig::Cosyvoice {
            workspace: "llm-fixture".into(),
            voice_id: "longanyang".into(),
            model: "cosyvoice-v3-flash".into(),
            rate: 125,
        };
        let request = voice_request(
            &client,
            cosy.endpoint().unwrap(),
            &cosy,
            "fixture-key",
            "试听文本",
        )
        .build()
        .unwrap();
        assert_eq!(
            request.url().host_str(),
            Some("llm-fixture.cn-beijing.maas.aliyuncs.com")
        );
        assert_eq!(
            request.url().path(),
            "/api/v1/services/audio/tts/SpeechSynthesizer"
        );
        assert_eq!(request.headers()["x-dashscope-sse"], "enable");
        assert_eq!(request.headers()["authorization"], "Bearer fixture-key");
        let payload: Value =
            serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(payload["model"], "cosyvoice-v3-flash");
        assert_eq!(
            payload["input"],
            json!({ "text": "试听文本", "voice": "longanyang", "format": "wav", "sample_rate": 24000, "rate": 1.25 })
        );

        let fish = VoiceConfig::FishAudio {
            voice_id: "fixture-voice".into(),
            model: "s3-pro".into(),
        };
        let request = voice_request(
            &client,
            fish.endpoint().unwrap(),
            &fish,
            "fixture-key",
            "试听文本",
        )
        .build()
        .unwrap();
        assert_eq!(request.url().path(), "/v1/tts");
        assert_eq!(request.headers()["model"], "s3-pro");
        let payload: Value =
            serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(
            payload,
            json!({ "text": "试听文本", "reference_id": "fixture-voice", "format": "wav", "sample_rate": 44100 })
        );
    }

    #[test]
    fn assembles_wav_across_sse_boundaries_and_requires_completion() {
        let mut wav = Cursor::new(Vec::new());
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(&mut wav, spec).unwrap();
        for sample in 0..64_i16 {
            writer.write_sample(sample * 100).unwrap();
        }
        writer.finalize().unwrap();
        let wav = wav.into_inner();
        let mut events = String::new();
        for part in wav.chunks(31) {
            let data = json!({ "output": { "type": "sentence-synthesis", "audio": { "data": STANDARD.encode(part) }, "finish_reason": "null" } });
            events.push_str(&format!("event:result\r\ndata:{data}\r\n\r\n"));
        }
        let mut incomplete = CosyStream::default();
        assert!(!incomplete.feed(events.as_bytes()).unwrap());
        assert!(incomplete.finish().is_err());
        events.push_str("event:result\ndata:{\"output\":{\"finish_reason\":\"stop\",\"audio\":{\"url\":\"https://fixture.example/audio\"}}}\n\n");
        let mut stream = CosyStream::default();
        assert!(
            events
                .as_bytes()
                .chunks(7)
                .any(|part| stream.feed(part).unwrap())
        );
        let decoded = stream.finish().unwrap();
        assert_eq!(decoded, wav);
        assert!(crate::audio::from_wav(decoded, "试听").is_ok());
        for bad in [
            "event:error\ndata:{\"code\":\"fixture\"}\n\n",
            "data:{\"output\":{\"audio\":{\"data\":\"not base64\"}}}\n\n",
        ] {
            assert!(CosyStream::default().feed(bad.as_bytes()).is_err());
        }
    }
}

pub fn voice_request(
    client: &Client,
    endpoint: Url,
    config: &VoiceConfig,
    key: &str,
    text: &str,
) -> RequestBuilder {
    let request = client.post(endpoint).bearer_auth(key);
    match config {
        VoiceConfig::FishAudio { model, voice_id } => request.header("model", model.as_str()).json(&json!({
            "text": text, "reference_id": voice_id, "format": "wav", "sample_rate": 44100,
        })),
        VoiceConfig::Cosyvoice { model, voice_id, rate, .. } => request
            .header("X-DashScope-SSE", "enable")
            .header("Accept", "text/event-stream")
            .json(&json!({
                "model": model,
                "input": { "text": text, "voice": voice_id, "format": "wav", "sample_rate": 24000, "rate": f64::from(*rate) / 100.0 },
            })),
    }
}

#[derive(Default)]
pub struct CosyStream {
    wire_bytes: usize,
    line: Vec<u8>,
    data: Vec<u8>,
    rejected: bool,
    wav: Vec<u8>,
    finished: bool,
}

impl CosyStream {
    pub fn feed(&mut self, chunk: &[u8]) -> Result<bool> {
        self.wire_bytes += chunk.len();
        if self.wire_bytes > MAX_SSE_BYTES {
            return Err("百炼 CosyVoice 返回的数据超出限制。".into());
        }
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            self.line.extend_from_slice(part);
            if part.ends_with(b"\n") {
                let line = self.line.strip_suffix(b"\n").ok_or(STREAM_ERROR)?;
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if line.is_empty() {
                    self.event()?;
                } else if let Some(value) = line.strip_prefix(b"data:") {
                    if !self.data.is_empty() {
                        self.data.push(b'\n');
                    }
                    self.data
                        .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
                } else if let Some(value) = line.strip_prefix(b"event:") {
                    self.rejected = value.strip_prefix(b" ").unwrap_or(value) == b"error";
                }
                self.line.clear();
                if self.finished {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    fn event(&mut self) -> Result<()> {
        if std::mem::take(&mut self.rejected) {
            return Err("百炼 CosyVoice 合成失败，请检查模型、音色、密钥和额度。".into());
        }
        if self.data.is_empty() {
            return Ok(());
        }
        let result: Value = serde_json::from_slice(&self.data).map_err(|_| STREAM_ERROR)?;
        self.data.clear();
        if result.get("code").is_some_and(|code| !code.is_null()) {
            return Err("百炼 CosyVoice 拒绝合成，请检查模型、音色、密钥和额度。".into());
        }
        let output = result.get("output").ok_or(STREAM_ERROR)?;
        if let Some(encoded) = output["audio"]["data"]
            .as_str()
            .filter(|value| !value.is_empty())
        {
            let bytes = STANDARD.decode(encoded).map_err(|_| STREAM_ERROR)?;
            if self.wav.len() + bytes.len() > MAX_AUDIO_BYTES {
                return Err("百炼 CosyVoice 返回的音频超出限制。".into());
            }
            self.wav.extend(bytes);
        }
        match output["finish_reason"].as_str() {
            Some("stop") => self.finished = true,
            None | Some("null") => {}
            _ => return Err(STREAM_ERROR.into()),
        }
        Ok(())
    }

    pub fn finish(self) -> Result<Vec<u8>> {
        if !self.finished || self.wav.is_empty() {
            return Err(STREAM_ERROR.into());
        }
        Ok(self.wav)
    }
}
