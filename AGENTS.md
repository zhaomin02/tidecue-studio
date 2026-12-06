# TideCue Studio · 潮汐直播台维护指南

## 仓库与范围

- 只维护 [zhaomin02/tidecue-studio](https://github.com/zhaomin02/tidecue-studio)。本机从 `C:\Code-Project\Git-Project\tidecue-studio` 工作；如果会话打开的是旧仓库，先核对 `git rev-parse --show-toplevel`、`git remote -v` 和 `git status --short`。
- `dafeiyu-ai-vtuber` 只读参考，不改动、不向其推送；不重建独立的 `tidecue-studio-next`。保留工作区中与任务无关的改动。
- 以当前 Tauri 2 + Rust + React/TypeScript/Vite 的独立实现为准。早期复用旧引擎的方案已废弃：不恢复旧 WebUI、Python sidecar、旧配置迁移或外置弹幕监听器。旧项目只用于理解需求和方案取舍。
- 本仓库的 Git 提交标题和正文（如有）使用中文；代码标识、文件名和专有名词可保留原文。

## 产品与品牌

- 离线试播不需要账号、密钥、网络、VPN 或 OBS；保留本地测试音、字幕与口型反馈。联网模型测试、语音试听或会产生费用的操作应先说明并由用户确认，不自动重试可能计费的请求。
- 正式直播只要求打开潮汐直播台、OBS Studio、抖音直播伴侣。OBS 浏览器来源取舞台画面，直播伴侣接收画面和音频；真人负责开播、下播。本机停止不等于平台下播，不代改 OBS 场景或直播伴侣设置。
- 用文字分别显示离线试播、模拟互动、模型测试、本机就绪、实际收到授权弹幕、用户确认开播；不把模拟或本机状态显示为真实平台状态。新增设置不要挤占首页的主操作。
- 对外用 **TideCue Studio／潮汐直播台**，安装名称、快捷方式、窗口标题和产物名称不加 `Next`。保留 [月汐 SVG](branding/moon-tide.svg) 已确认的暗紫渐变、无立体效果的造型；界面配色从 Logo 延伸，未获明确要求不重画 Logo。AI 位图默认用 `cpa-imagegen`（`gpt-image-2.6`），失败时报告，不静默换模型或服务；SVG 不走位图生成。
- 对外名称与升级标识分开：`studio.tidecue.next`、`%LOCALAPPDATA%\TideCueStudioNext` 和 [NSIS 模板](src-tauri/windows/installer.nsi) 的 `INSTALL_REGISTRY_NAME` 用于保留桌面预览版的用户数据和覆盖升级能力。不要全局替换 `Next`；确需变更升级标识时先设计迁移与回退，并实测旧预览包升级。无需兼容旧 Python 项目的配置。

## 架构与安全边界

- 工作台在 `src/`，运行状态和原生操作由 `src-tauri/src/studio.rs` 管理；模型网络、设置、音频和舞台各有独立模块。管理操作只走 [白名单 Tauri 命令](src-tauri/capabilities/desktop.json)，不开放管理 HTTP 接口或扩大窗口权限。
- OBS 舞台由 `src-tauri/src/stage.rs` 提供，仅绑定 `127.0.0.1` 且只读；保持 Host 检查与舞台令牌隔离，不给预览管理权限。端口冲突要报告，不抢占或结束其他程序。
- 语言和语音请求默认按各自的目标地址使用当前 Windows 用户的代理，允许设置共用代理或分别覆盖。代理失败时明确报错，不悄悄直连；不改 Windows 代理、证书、路由或 VPN，不把模型代理规则用到 OBS 舞台。
- 真实弹幕只接允许桌面接收且允许 AI 处理的授权来源。未取得权限及发布契约前不启用、不宣称支持；不靠抓包、猜私有接口、读取 Cookie 或要求用户切换系统代理取得弹幕。
- 凭据使用当前 Windows 用户的 DPAPI 保存。设置使用原子写入，升级前备份；测试用脱敏夹具，日志、诊断和发行源码不包含密钥、代理地址或口令、舞台令牌及真实消息原文。

## API 契约核对

- 涉及请求/响应字段、路径、DTO、生成客户端或接入行为，先确认当前应用对应的 Apifox 项目 ID，不能从路径或目录 ID 猜。使用本机已认证的 `apifox` CLI 核对**已发布**契约，优先 `apifox project list`、`apifox endpoint list`、`apifox endpoint get`，检查分页、发布状态和重复定义。
- 只在确认项目归属并刷新数据后使用 API 文档 MCP；CLI 不可用、未认证或无法提供所需文档时，说明原因再用浏览器。区分发布契约、开发中定义、源码推断和运行响应；不能编造缺失的接口信息。未纳入 Apifox 的第三方服务以其官方文档为准。

## 本地开发与验收

开发环境使用 Node.js 24、Rust x64 MSVC、Visual Studio Build Tools（桌面 C++）与 WebView2。运行发行包不要求 Python 或 Node。命令在仓库根目录执行：

```powershell
npm ci
npm run icons
npm run build
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```

- 图标从原始 SVG 生成；`npm run build` 同时准备开发环境的 OBS 舞台静态资源。按改动范围跑最相关的测试；改动 IPC 时同步检查 Rust 注册、Tauri 权限和 TypeScript 类型。
- Windows 10 22H2 x64 和 Windows 11 x64 是验收目标。按[验收门禁](docs/release-gates.md)分别验证双包、中文路径离线试播、无播放设备、OBS 横竖屏、VPN 与两路模型代理、覆盖升级和回退。单机测试、CI 或模拟互动都不能替代干净系统测试和授权账号实播；未验证项如实记录。

## 打包与发布

- 用 `pwsh -File scripts/package-windows.ps1` 从锁定依赖构建。每版必须同时交付 Windows x64 免安装 ZIP 和 NSIS 安装 EXE，并提供对应源码、第三方许可清单和 `SHA256SUMS.txt`。新增构建所需文件时同步更新脚本的源码白名单，不打包整个工作区。
- 双包缺 WebView2 时指引用户从微软官网下载，不让安装包静默联网安装。不得捆绑 OBS、直播伴侣、VPN 或授权未明确的 SDK、模型、音色、歌曲和角色素材。保留仓库 GPL-3.0-only 及 Tauri NSIS 模板 MIT 许可与署名。
- 发版时保持 npm、Cargo、Tauri 的版本一致。CI 只产出制品；没有本次明确授权，不提交、不推送、不打标签、不发布 Release。正式实播门禁未通过的构建只能标为预览，不能宣称为正式实播版本。

## 参考项目与官方文档

| 参考 | 用途 |
| --- | --- |
| [大肥鱼旧项目](https://github.com/zbsdsb/dafeiyu-ai-vtuber)、[AI-Vtuber](https://github.com/Ikaros-521/AI-Vtuber) | 历史项目和原始上游，用于理解主播工作流，不作为运行依赖。 |
| [dy-barrage-grab](https://gitee.com/apebyte/dy-barrage-grab) | 旧弹幕方案的历史参考，不集成、不捆绑，不采用其代理抓包方式。 |
| [Tauri 权限](https://v2.tauri.app/security/capabilities/)、[Microsoft WebView2](https://developer.microsoft.com/microsoft-edge/webview2/#download-section) | 桌面权限边界与运行时安装。 |
| [OBS 浏览器来源](https://obsproject.com/kb/browser-source)、[抖音互动工具接入指南](https://developer.open-douyin.com/docs/resource/zh-CN/live-interactive-tools/introduction/interactive-tools-guide) | 舞台输出和授权接入；看到文档不等于取得权限。 |
| [DeepSeek API](https://api-docs.deepseek.com/api/create-chat-completion/)、[Fish Audio API](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech) | 模型与语音的官方文档，改动接入时重新核对。 |
