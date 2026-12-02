<div align="center">
  <img src="docs/tidecue-icon.png" width="120" height="120" alt="潮汐直播台 · 月汐" />
  <h1>潮汐直播台 / TideCue Studio</h1>
</div>

本地 AI 虚拟主播工作台。桌面程序负责会话、舞台和诊断；由真人在 OBS 与直播伴侣确认并发布。**启动本地主播不等于已经在平台开播。**

## 系统要求

正式版的兼容目标是 **Windows 10 22H2 x64（内部版本 19045）和 Windows 11 x64**。两个系统使用相同的免安装包和安装包，正式发布前须[分别验收](docs/release-gates.md#桌面系统验收)。

两种包都内置 Python，试播不用另装 Python、Node 或 OBS。两种包均需 Microsoft Edge WebView2 Runtime，不会在安装或首次启动时自动联网下载它。若缺少运行时，从[微软官网下载 Evergreen Standalone Installer x64](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)；可在另一台电脑下载后离线安装。

## 下载与安装

| 版本 | 下载文件 | 使用方式 |
| --- | --- | --- |
| 免安装版 | `TideCueStudio-v1.0.0-win-x64.zip` | 完整解压，双击 `TideCueStudio.exe`；不要单独移动 EXE。 |
| 安装版 | `TideCueStudio-v1.0.0-win-x64-setup.exe` | 双击安装向导，为当前 Windows 用户安装。从开始菜单打开，在 Windows 的应用设置中卸载。 |

两种方式选一种即可。下载后可用 `Get-FileHash -Algorithm SHA256` 和 `SHA256SUMS.txt` 核对。

## 从试播到正式输出

1. 「体验试播」使用原创潮汐鳐和程序生成的测试音。不开监听、不访问模型服务、不向 OBS 推送。接着用「首次设置」配置人设与声音，或预览并导入旧配置。
2. 「准备直播」启动本地引擎、字幕和舞台。使用抖音时，外部监听工具由你自行配置并启动；它不会随包安装，也不会被潮汐关闭或接管。
3. 在「舞台编辑」复制来源地址与尺寸，或导出独立的 OBS 场景集合。设置视频输出、虚拟摄像机和电脑音频后，在直播伴侣里检查并手动发布。

授权 Live2D 可在「接入与高级」导入旧舞台素材目录，必须包含原有 Cubism 渲染脚本及对应模型。没有这些第三方素材时仍可使用原创潮汐鳐。点歌的读时长和切歌需要本机 FFmpeg。转载角色、模型、声音和音乐前请检查相应许可；使用可授权的直播接入方式，保持真人值守。

## 配置与更新

同一 Windows 用户下，两种包共用 `%LOCALAPPDATA%\TideCueStudio` 中的配置和素材。卸载安装版或删除免安装版的程序目录不会删除这些数据；切换前请从托盘退出当前程序。设置与画面都有草稿，运行时固定使用一次启动时的配置快照；先保存，再停止/启动以应用新版。导入不会改旧配置，备份使用当前 Windows 用户的 DPAPI 凭据；更换 Windows 用户或机器后需重填 Key。

升级：在「系统与版本」先备份，退出托盘程序，下载并核对新版 SHA-256。安装版运行新版安装向导；免安装版解压到**新目录**。回退时退出新版，安装版先卸载新版再装旧版，免安装版可直接打开旧程序，然后恢复和旧版兼容的备份。应用不自动安装更新。

## 开发和构建

需要 Node 24、Windows MSVC C++ 构建工具、Rust x64 MSVC 和 WebView2。先执行：

```powershell
npm ci
pwsh -NoProfile -File scripts/prepare-python.ps1
npm run tauri -- dev
```

构建及本机验证：

```powershell
.\.build\python\python.exe -m unittest discover -s tests -v
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run build
npx playwright install chromium
npm test
pwsh -NoProfile -File scripts/build-release.ps1
```

发行脚本一次生成安装 EXE、免安装 ZIP、对应源码和校验清单，均在 `release/`。首次打包可能需要联网获取 NSIS 构建工具。源码和许可证应与两个应用制品一起发布。可运行 `node scripts/smoke_desktop.mjs <安装或解压后的 TideCueStudio.exe>` 复核 WebView2 与脱离系统 Python PATH 的启动；本机真实音频测试用 PowerShell 设置 `$env:TIDECUE_TEST_PHYSICAL_AUDIO='1'`，会播放短测试音。真实模型、平台消息和直播伴侣由维护者按 [验收记录](docs/release-gates.md) 核对。

应用图标以 [SVG](public/assets/tidecue-icon.svg) 为源。安装项目依赖后，用 Python 运行 `scripts/make_icon.py` 可重新生成 Windows ICO 和 512 × 512 透明 PNG。

## 源码来源与许可

- 直接来源：[zbsdsb/dafeiyu-ai-vtuber](https://github.com/zbsdsb/dafeiyu-ai-vtuber)，基线 `fa93c083cae4b08af0f7e11bd9cad9c36e182414`，另含审计过的工作树文件，逐文件基线和 SHA-256 见 `MIGRATION-SOURCE.json`。
- 原始上游：[Ikaros-521/AI-Vtuber (Luna AI)](https://github.com/Ikaros-521/AI-Vtuber)。保留原作者署名；主体沿用 [GPL-3.0](LICENSE)，第三方依赖各依其许可证。
- [EasyCLIProxyAPI](https://github.com/router-for-me/EasyCLIProxyAPI) 是独立桌面控制、核心版本与发布体验的参考，没有复制它的商标、界面或媒体。
- 本项目不携带旧配置、旧 Git 历史、商业音色、未授权模型、OBS、直播伴侣或需要安装代理/证书的工具。详细映射和迁移限制见 [迁移清单](docs/migration.md)。
