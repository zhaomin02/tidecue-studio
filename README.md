<img src="branding/moon-tide.svg" width="96" alt="潮汐直播台月汐图标">

# TideCue Studio · 潮汐直播台

一个重新实现的 Windows 本地主播工作台。潮汐提供角色、舞台、语音和操作界面；OBS 负责画面，抖音直播伴侣负责收音和真人开播/下播。没有第三方弹幕监听器、旧 WebUI 或 Python sidecar。

**当前版本为 `0.1.4` Windows 桌面预览，不含授权抖音真实弹幕接入，不是正式实播版。** 语言和语音可分别配置与验证。模拟输入、模型测试、本机舞台和用户确认平台开播均是分开的状态。

桌面重构统一在 `tidecue-studio` 的 `main` 维护，无需另一个 `tidecue-studio-next` 开发目录。重构前的版本仍可从 `v1.0.0-rc.3` 查阅，首个重构预览见 `next-v0.1.0`。从 `0.1.2` 起，安装后的应用名称为「TideCue Studio」，快捷方式名称为「潮汐直播台」，仍可覆盖升级旧预览版。

## 开始使用

1. 安装版本运行 `-setup.exe`；免安装版本先完整解压，运行其中的 `TideCueStudio.exe`。两种包都需要微软的 [Edge WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)。缺少时选择 Standalone Installer x64；安装包不会主动下载它。最终兼容目标为 Windows 10 22H2 x64 和 Windows 11 x64，逐项证据见[验收门禁](docs/release-gates.md)。
2. 「体验试播」使用本机生成的声音与已选角色（默认原创月汐鳐）；不需要网络、密钥、VPN 或 OBS。试听前关闭直播伴侣收音，避免系统声音被误收。
3. 在「模型与声音」分别选语言和语音服务商，填好连接信息，手动选择模型后点「保存设置」。可分别测试回复和播放，再用模拟弹幕联调已保存的两路配置，不会变成真实弹幕。
4. 如需预览 OBS 画面，在工作台点「准备本机舞台」并复制地址。在 OBS 添加**浏览器来源**，按潮汐显示的尺寸设置，竖屏 1080 × 1920 或横屏 1920 × 1080。OBS 虚拟摄像头传画面；直播伴侣另选同一个 Windows 播放设备收音。避免重复收音，不需要虚拟声卡。已启动本机舞台不代表平台已开播。

## 本机 Live2D 角色

- 在「舞台 → 角色」点「导入 Live2D」，选择本机 `.model3.json`。保留 `.moc3` 和 PNG 贴图的原目录结构。可管理多套角色；移除只删除潮汐角色库中的副本，不修改原文件。
- 首次使用点「载入本地 Core」，选择 [Live2D 官方 Web Core 5.1.0](https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js)（校验值见 `src-tauri/src/avatar.rs`）。旧版大肥鱼目录中匹配同一版本的 `Live2D/js/live2dcubismcore.js` 也可选。其他 Core 版本和未知脚本不会执行；应用不会自动下载 SDK、组件或角色。
- 在角色列表选择后可立即本机预监，点「保存设置」后供下次准备 OBS 舞台使用。已经运行的 OBS 舞台不热切角色；停下并重新准备即可用新角色。导入或移除前请停止本机舞台，移除当前角色前先切换并保存。
- 支持与兼容 Core 匹配的 Cubism `.model3.json`、PNG、口型和基础待机（眨眼、呼吸，取决于模型参数）。当前不播放模型自带的动作、表情或音频，也不求解物理；角色无法加载时会回到月汐鳐。OBS 浏览器来源需要支持 WebGL 和 OffscreenCanvas。
- 角色副本与 Core 保存在 `%LOCALAPPDATA%\TideCueStudioNext\avatars`，设置备份只保存角色选择，不包含角色资源；跨机器恢复后需重新导入并选择模型。安装包不带 Cubism SDK、Core 或大肥鱼模型。请只导入有权使用的角色；公开发行或商业使用前分别核对角色授权和 [Cubism SDK 发行许可](https://www.live2d.com/zh-CHS/sdk/license/)。

## 模型配置与测试

- **语言**：选择 DeepSeek、智谱、智谱 GLM Coding Plan 或 OpenAI 兼容。DeepSeek 和支持 `/models` 的兼容服务可点「获取模型」，从返回的 ID 中手选语言模型；获取失败或模型没列出时可手填。自填 Base URL 时保留 `/v1` 等服务商前缀，不填 `/models`、`/messages`、`/chat/completions` 或 `/responses` 等接口路径。本机 Ollama 示例为 `http://127.0.0.1:11434/v1`。
- **智谱**：普通「智谱」使用标准 API 密钥，可选 `glm-4.7-flash` 等候选。「智谱 GLM Coding Plan」使用独立的套餐密钥与[专用地址](https://docs.bigmodel.cn/cn/coding-plan/tool/others)，不会回退到标准 API。可手选 `glm-5.4`、`glm-5.3`、`glm-5.3-flash`，也可手填 ID；候选不是账号授权列表。潮汐直播台不在智谱公布的适用工具列表中，请仅在获智谱授权时使用套餐配置；一般直播请使用标准 API。
- **语音**：支持 Fish Audio S2.1 Pro、S2.1 Pro Free、S3 Pro，以及阿里云百炼北京业务空间的 CosyVoice V3 Flash、V3 Plus。填写该服务的密钥，再手选语音模型并填写有权使用的音色 ID。试听在所选 Windows 设备实际播放，须先停本机 OBS 舞台并关闭直播伴侣收音。
- 「管理配置」可新增同服务商的独立配置，也保留 Anthropic Messages、OpenAI 官方 Chat Completions 和 Responses。语言仅支持单轮非流式文本；Responses 发送 `store: false`，不续接服务端会话。获取列表不保存设置或发送测试文本；测试使用当前编辑值，确认后才联网，可能计费。协议、目标地址、认证方式或百炼业务空间改变后，不沿用原密钥。主播人设由全部语言配置共用，播放设备由全部语音配置共用。

## 代理与 VPN

- 「模型网络」默认**跟随当前 Windows 用户的代理**，按实际请求地址解析。可将默认规则改为现有 VPN 的本机 HTTP 或 SOCKS5 端口，两路共用；也可以各自指定。远程地址必须用 HTTPS；本机回环 HTTP 须给语言规则选择「不加应用代理」。
- 「不加应用代理」禁用的是 TideCue 对该请求添加的 HTTP/SOCKS 代理，不更改操作系统路由。VPN 隧道照常工作。潮汐不修改 Windows 代理、证书或 VPN，也不为模型代理添加端口占用。
- 单档测试用当前规则；模拟联调与人工播报用已保存的规则。指定代理不可用时不降级直连；不会自动重试可能计费的模型请求。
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

`npm run build` 也为开发中的 OBS 服务准备前端静态资源。发布候选用 `pwsh -File scripts/package-windows.ps1`；产物保存在 `release/TideCueStudio-v<版本>/`，不会覆盖 `release/` 根目录中的旧版本文件。Win10 上可从 Windows PowerShell 运行相同脚本。CI 只生成制品，不推送或发布版本。

用户数据在 `%LOCALAPPDATA%\TideCueStudioNext`，安装版与免安装版共用，不读取大肥鱼配置。首次保存新版设置前，已有模型配置档的预览会保留原始 `pre-provider-models.json`；更早的单模型版会保留 `pre-model-profiles.json`。设置经临时文件原子写入。升级前仍建议在「系统」备份 `backup.json`。需要降级时，退出潮汐并保留新 `settings.json` 的副本，再将相应的旧备份复制为 `settings.json`，用同一 Windows 用户启动旧程序。密钥与代理密码由当前用户的 DPAPI 加密；诊断不会导出凭据、代理地址、舞台令牌或消息原文。

## 来源与发布门禁

新实现依照 [GPL-3.0](LICENSE) 发布，沿用 TideCue Studio 已确认的暗紫渐变「月汐」Logo；月汐鳐、舞台和本地测试音为本项目自制。模型接入依据 [DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion/)、[智谱 OpenAI SDK 兼容说明](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)、[Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create)、[OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create)、[Fish Audio](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech) 和[百炼 CosyVoice HTTP](https://help.aliyun.com/zh/model-studio/cosyvoice-tts-http-api) 的官方文档。模型列表依据 [DeepSeek Models](https://api-docs.deepseek.com/api/list-models) 和 [OpenAI Models](https://developers.openai.com/api/reference/resources/models/methods/list)。没有复制旧引擎、监听器或未授权音色，未捆绑 OBS、直播伴侣或 VPN。依赖许可清单随构建产物生成。

真实弹幕只接受明确允许桌面接收和 AI 处理的授权来源。参阅[抖音互动工具接入指南](https://developer.open-douyin.com/docs/resource/zh-CN/live-interactive-tools/introduction/interactive-tools-guide)。没有获批契约，不实现猜测接口、抓包、系统代理修改、读 Cookie 或 OCR 替代。

Windows 安装模板基于 Tauri CLI `2.13.0` 的 NSIS 模板，按 [MIT 许可](src-tauri/windows/TAURI-LICENSE-MIT.txt) 使用。它保留 `0.1.0` / `0.1.1` 的安装注册表标识和位置，同时让应用名、安装器标题和快捷方式不显示临时的 Next 名称。
