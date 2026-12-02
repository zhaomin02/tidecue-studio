<img src="branding/moon-tide.svg" width="96" alt="潮汐直播台月汐图标">

# TideCue Studio · 潮汐直播台

一个重新实现的 Windows 本地主播工作台。潮汐提供角色、舞台、语音和操作界面；OBS 负责画面，抖音直播伴侣负责收音和真人开播/下播。没有第三方弹幕监听器、旧 WebUI 或 Python sidecar。

**当前版本为 `0.1.1` 桌面重构预览，不含授权抖音真实弹幕接入，不是正式实播版。** 两个在线模型可用自己的凭据分别验证。模拟输入、模型测试、本机舞台和用户确认平台开播均是分开的状态。

桌面重构统一在 `tidecue-studio` 的 `main` 维护，无需另一个 `tidecue-studio-next` 开发目录。重构前的版本仍可从 `v1.0.0-rc.3` 查阅，首个重构预览见 `next-v0.1.0`。安装包名称和数据目录仍沿用预览版标识。

## 开始使用

1. 安装版本运行 `-setup.exe`；免安装版本先完整解压，运行其中的 `TideCueStudio.exe`。两种包都需要微软的 [Edge WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)。缺少时选择 Standalone Installer x64；安装包不会主动下载它。最终兼容目标为 Windows 10 22H2 x64 和 Windows 11 x64，逐项证据见[验收门禁](docs/release-gates.md)。
2. 「体验试播」使用本机生成的声音与原创月汐鳐；不需要网络、密钥、VPN 或 OBS。试听前关闭直播伴侣收音，避免系统声音被误收。
3. 在「模型与声音」保存 DeepSeek 和 Fish Audio 的 API Key、已获许可的音色 ID，选择 Windows 音频输出。分别确认并测试语言与语音。输入模拟弹幕可以联调两个模型，但不会变成真实弹幕。
4. 如需预览 OBS 画面，在工作台点「准备本机舞台」并复制地址。在 OBS 添加**浏览器来源**，按潮汐显示的尺寸设置，竖屏 1080 × 1920 或横屏 1920 × 1080。OBS 虚拟摄像头传画面；直播伴侣另选同一个 Windows 播放设备收音。避免重复收音，不需要虚拟声卡。已启动本机舞台不代表平台已开播。

## 代理与 VPN

- 「模型网络」默认**跟随当前 Windows 用户的代理**，按 DeepSeek、Fish Audio 各自的请求地址解析。可将默认规则改为现有 VPN 的本机 HTTP 或 SOCKS5 端口，两者共用；也可以各自指定。
- 「不加应用代理」禁用的是 TideCue 对该请求添加的 HTTP/SOCKS 代理，不更改操作系统路由。VPN 隧道照常工作。潮汐不修改 Windows 代理、证书或 VPN，也不为模型代理添加端口占用。
- 网络设置保存后用于下一次请求。指定代理不可用时不降级直连；不会自动重试可能计费的模型请求。不添加模型代理也不绕过 Windows DNS、路由或 TLS 验证。
- 代理规则不作用于 OBS 的回环舞台。若 VPN 有自定义局域网/回环拦截，需在该客户端按自己的网络策略检查；潮汐不会替你修改它。

## 开发、打包和数据

构建需要 Node.js 24、Rust x64 MSVC、Visual Studio Build Tools 的桌面 C++ 组件和 WebView2。运行的桌面包不需要另装 Python 或 Node。

```powershell
npm ci
npm run icons
npm run build
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```

`npm run build` 也为开发中的 OBS 服务准备前端静态资源。发布候选用 `pwsh -File scripts/package-windows.ps1`；产物保存在 `release/TideCueStudioNext-v<版本>/`，不会覆盖 `release/` 根目录中的旧版本文件。Win10 上可从 Windows PowerShell 运行相同脚本。CI 只生成制品，不推送或发布版本。

用户数据在 `%LOCALAPPDATA%\TideCueStudioNext`，安装版与免安装版共用，与旧版数据隔离。程序不迁移旧配置。设置经临时文件原子写入；升级前在「系统」备份 `backup.json`，回退程序后恢复同一 Windows 用户的备份。密钥与代理密码由当前用户的 DPAPI 加密；诊断不会导出凭据、代理地址、舞台令牌或消息原文。

## 来源与发布门禁

新实现依照 [GPL-3.0](LICENSE) 发布，沿用 TideCue Studio 已确认的暗紫渐变「月汐」Logo；月汐鳐、舞台和本地测试音为本项目自制。DS/语音集成分别依据 [DeepSeek API](https://api-docs.deepseek.com/api/create-chat-completion) 和 [Fish Audio REST 文档](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)。没有复制旧引擎、监听器或未授权音色，未捆绑 OBS、直播伴侣或 VPN。依赖许可清单随构建产物生成。

真实弹幕只接受明确允许桌面接收和 AI 处理的授权来源。参阅[抖音互动工具接入指南](https://developer.open-douyin.com/docs/resource/zh-CN/live-interactive-tools/introduction/interactive-tools-guide)。没有获批契约，不实现猜测接口、抓包、系统代理修改、读 Cookie 或 OCR 替代。
