use std::{
    io::Cursor,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use rodio::{
    Device, DeviceTrait, OutputStreamBuilder, Sink,
    buffer::SamplesBuffer,
    cpal::{default_host, traits::HostTrait},
};
use tokio_util::sync::CancellationToken;

use crate::settings::Result;

pub struct Clip {
    channels: u16,
    sample_rate: u32,
    samples: Vec<f32>,
    captions: Vec<(f32, String)>,
}

impl Clip {
    fn seconds(&self) -> f32 {
        self.samples.len() as f32 / f32::from(self.channels) / self.sample_rate as f32
    }

    fn envelope(&self) -> Vec<f32> {
        let width = (self.sample_rate as usize / 32).max(1) * usize::from(self.channels);
        self.samples
            .chunks(width)
            .map(|part| {
                ((part.iter().map(|sample| sample * sample).sum::<f32>() / part.len() as f32)
                    .sqrt()
                    * 4.4)
                    .clamp(0.0, 1.0)
            })
            .collect()
    }
}

pub fn demo() -> Clip {
    let sample_rate = 44_100;
    let phrase_seconds = 1.55;
    let phrases = [
        "月汐试播 · 正在播放本地测试音",
        "看这里，口型随声音变化",
        "试播不联网，也不会触发直播",
    ];
    let last = phrases.len() as f32 * phrase_seconds;
    let samples = (0..(last * sample_rate as f32) as usize)
        .map(|index| {
            let time = index as f32 / sample_rate as f32;
            let phase = time % phrase_seconds;
            let beat = (phase * 2.9).fract();
            let envelope = (beat * 13.0).min(1.0) * ((0.59 - beat) * 6.0).clamp(0.0, 1.0);
            let pitch = [330.0, 392.0, 494.0][((time / phrase_seconds) as usize).min(2)];
            let tone = std::f32::consts::TAU * pitch * time;
            envelope * (tone.sin() * 0.19 + (tone * 2.0).sin() * 0.025)
        })
        .collect();
    Clip {
        channels: 1,
        sample_rate,
        samples,
        captions: phrases
            .into_iter()
            .enumerate()
            .map(|(index, line)| ((index + 1) as f32 * phrase_seconds, line.into()))
            .collect(),
    }
}

pub fn from_wav(bytes: Vec<u8>, text: &str) -> Result<Clip> {
    let mut reader = hound::WavReader::new(Cursor::new(bytes))
        .map_err(|_| "语音服务未返回可播放的 WAV 音频。")?;
    let spec = reader.spec();
    if !(1..=2).contains(&spec.channels)
        || !(8000..=96000).contains(&spec.sample_rate)
        || reader.duration() == 0
        || reader.duration() > spec.sample_rate * 90
    {
        return Err("语音返回的音频长度、轨道数或采样率不受支持。".into());
    }
    let samples = match spec.sample_format {
        hound::SampleFormat::Int if (8..=32).contains(&spec.bits_per_sample) => {
            let scale = (1u64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|sample| sample as f32 / scale))
                .collect::<std::result::Result<Vec<_>, _>>()
        }
        hound::SampleFormat::Float if spec.bits_per_sample == 32 => {
            reader.samples::<f32>().collect()
        }
        _ => return Err("语音返回的 WAV 编码不受支持。".into()),
    }
    .map_err(|_| "语音返回的 WAV 不完整。")?;
    if samples.iter().any(|sample| !sample.is_finite())
        || !samples.iter().any(|sample| sample.abs() > 0.0004)
    {
        return Err("语音返回的音频无效或没有声音。".into());
    }
    let mut clip = Clip {
        channels: spec.channels,
        sample_rate: spec.sample_rate,
        samples,
        captions: Vec::new(),
    };
    let characters: Vec<char> = text.trim().chars().collect();
    let length = characters.len().max(1);
    clip.captions = characters
        .chunks(42)
        .enumerate()
        .map(|(index, part)| {
            (
                ((index * 42 + part.len()) as f32 / length as f32) * clip.seconds(),
                part.iter().collect(),
            )
        })
        .collect();
    Ok(clip)
}

pub fn devices() -> Result<Vec<String>> {
    let mut devices: Vec<String> = default_host()
        .output_devices()
        .map_err(|_| "无法读取 Windows 播放设备。")?
        .filter_map(|device| device.name().ok())
        .collect();
    devices.sort_unstable();
    devices.dedup();
    Ok(devices)
}

fn device(name: &str) -> Result<Device> {
    let host = default_host();
    if name.is_empty() {
        return host
            .default_output_device()
            .ok_or_else(|| "找不到 Windows 默认播放设备。".into());
    }
    host.output_devices()
        .map_err(|_| "无法读取 Windows 播放设备。")?
        .find(|device| device.name().is_ok_and(|selected| selected == name))
        .ok_or_else(|| "选定的播放设备不可用；请在「模型与声音」重新选择。".into())
}

pub fn check_device(name: &str) -> Result<()> {
    device(name)?
        .default_output_config()
        .map_err(|_| "无法读取选定设备的播放格式。")?;
    Ok(())
}

pub fn play(
    clip: Clip,
    output: &str,
    cancel: CancellationToken,
    frame: impl Fn(&str, f32),
) -> Result<()> {
    if cancel.is_cancelled() {
        return Err("操作已停止。".into());
    }
    let stream_error = Arc::new(AtomicBool::new(false));
    let marker = stream_error.clone();
    let mut stream = OutputStreamBuilder::from_device(device(output)?)
        .map_err(|_| "无法打开选定的声卡。")?
        .with_error_callback(move |_| marker.store(true, Ordering::Relaxed))
        .open_stream()
        .map_err(|_| "无法打开选定的声卡。")?;
    stream.log_on_drop(false);
    let envelope = clip.envelope();
    let deadline = Instant::now() + Duration::from_secs_f32(clip.seconds() + 6.0);
    let sink = Sink::connect_new(stream.mixer());
    sink.append(SamplesBuffer::new(
        clip.channels,
        clip.sample_rate,
        clip.samples,
    ));
    let mut moved = false;
    while !sink.empty() {
        if cancel.is_cancelled() {
            sink.stop();
            return Err("操作已停止。".into());
        }
        if stream_error.load(Ordering::Relaxed) || Instant::now() > deadline {
            return Err("播放设备断开或没有完成播放。".into());
        }
        let elapsed = sink.get_pos().as_secs_f32();
        moved |= elapsed > 0.0;
        let line = clip
            .captions
            .iter()
            .find(|(end, _)| elapsed < *end)
            .map(|(_, text)| text.as_str())
            .unwrap_or_default();
        frame(
            line,
            envelope
                .get((elapsed * 32.0) as usize)
                .copied()
                .unwrap_or_default(),
        );
        thread::sleep(Duration::from_millis(32));
    }
    if !moved || stream_error.load(Ordering::Relaxed) {
        return Err("播放设备未报告有效播放进度。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_has_signal_silence_and_three_timed_cues() {
        let clip = demo();
        let amplitude = clip.envelope();
        assert!(amplitude.iter().any(|level| *level > 0.2));
        assert!(amplitude.contains(&0.0));
        assert_eq!(clip.captions.len(), 3);
        assert!(clip.seconds() > 4.0 && clip.seconds() < 5.0);
    }

    #[test]
    fn wav_uses_real_samples_for_mouth_and_rejects_unplayable_data() {
        let mut bytes = Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut bytes,
            hound::WavSpec {
                channels: 1,
                sample_rate: 8000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for index in 0..8000 {
            writer
                .write_sample::<i16>(if index < 4000 { 12700 } else { 0 })
                .unwrap();
        }
        writer.finalize().unwrap();
        let clip = from_wav(bytes.into_inner(), "测试字幕").unwrap();
        assert_eq!(clip.captions, vec![(1.0, "测试字幕".into())]);
        assert!(clip.envelope().first().unwrap() > &0.5);
        assert_eq!(clip.envelope().last(), Some(&0.0));
        assert!(from_wav(b"not a wave".to_vec(), "").is_err());
    }
}
