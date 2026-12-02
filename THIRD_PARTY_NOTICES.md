# Third-party source and distribution notices

- Engine derived from `zbsdsb/dafeiyu-ai-vtuber` and Ikaros-521's AI-Vtuber. The provenance manifest and GPL-3.0 text are included in the source package.
- The vendored blivedm and SenseVoice source retain their upstream license files. No pretrained models, Cubism SDK, original avatar, sample recordings, or broadcaster tools are redistributed by this package.
- CPython is from the pinned Astral `python-build-standalone` Windows build specified in `scripts/python-runtime.json`. Its packaged license and Python package license metadata are retained in the runtime directory.
- Pygame 2.6.1 is shipped as a separate Python package without its example recordings. Its license is included; the [upstream tagged source](https://github.com/pygame/pygame/tree/2.6.1) includes Pygame and the license notices for the wheel's linked libraries.
- A build emits the pinned Python distributions and Rust/npm license inventory. Dependency licenses copied from installed metadata are in `third-party/`. Release review still checks any package whose author did not declare license metadata.
- The Windows setup uses the separate [NSIS 3.13](https://github.com/nsis-dev/nsis/tree/v313) installer and [Tauri NSIS utilities 0.6.1](https://github.com/tauri-apps/nsis-tauri-utils/tree/nsis_tauri_utils-v0.6.1). Their notices are in [docs/installer-licenses](docs/installer-licenses).
- WebView2, OBS, FFmpeg, any external listener, third-party model weights and voice assets are obtained separately and are not covered by the TideCue source license.
- The TideCue ray, tidefield SVG and procedural rehearsal tone are authored for this project and accompany the GPL-3.0 source. No TTS provider is used to generate the rehearsal cue.
