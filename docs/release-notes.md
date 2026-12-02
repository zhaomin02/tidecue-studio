# TideCue Studio v1.0.0-rc.1 · Windows 11 x64 预发行版

面向试用与反馈，**不是正式版**。GitHub 标签为 `v1.0.0-rc.1`，程序内显示版本 `1.0.0`；应用内稳定版检查不会推送本次预发行版。

## 下载与试播

1. 下载 `TideCueStudio-v1.0.0-win-x64.zip`，可用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 与 `SHA256SUMS.txt` 核对。
2. 完整解压后运行 `TideCueStudio.exe`。本包未签名，需 Microsoft Edge WebView2 Runtime，内置 Python，无需另装 Python 或 Node。
3. 点击「体验试播」，离线查看画面、字幕和口型并播放本地测试音。不会启动平台监听或发布直播。

## 本版内容

- 首次配置与旧项目导入预览、独立的画面与配置草稿、横竖屏舞台，以及 OBS 浏览器来源和场景集合导出。
- 托盘管理本地会话，区分本地启动、收到弹幕与人工确认开播。停止本地引擎不会操作 OBS 或直播伴侣。
- 用户数据保存在 `%LOCALAPPDATA%\TideCueStudio`，凭据由当前 Windows 用户加密。提供备份恢复、脱敏诊断和手动版本检查。
- 另附对应源码包；便携 ZIP 内有 `THIRD_PARTY_NOTICES.md` 与 `third-party/` 许可清单。OBS、直播伴侣、监听工具、Live2D 模型/SDK、FFmpeg 及可选 ASR 需自行准备。

## 验收范围

已在现有 Windows 11 环境从中文路径运行解压包，验证了本机试播的音频、字幕、口型，以及 OBS 横竖屏导入。**尚未完成干净 Windows 11 验收，亦未完成真实弹幕至直播伴侣的端到端联调。** 不建议直接用于正式开播；详见仓库的发行验收记录。
