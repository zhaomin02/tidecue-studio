# TideCue Studio · Windows x64 发行候选

面向试用与反馈，**不是正式版**。兼容目标是 Windows 10 22H2 x64 和 Windows 11 x64。

## 本次更新

- 同时提供免安装 ZIP 与按当前用户安装的 EXE 向导，包含同一套程序和私有 Python 主播核心。
- 暗紫渐变「月汐」Logo 的配色已延伸到工作台、默认舞台和试播角色，不改动用户导入的素材或保存的配置。
- 两种包共用当前用户配置。切换之前先从托盘退出；卸载安装版保留用户数据。

## 下载与试播

1. **免安装版**：完整解压 `TideCueStudio-v1.0.0-win-x64.zip`，打开其中的 `TideCueStudio.exe`。
2. **安装版**：运行 `TideCueStudio-v1.0.0-win-x64-setup.exe`，完成后从开始菜单启动。两种包都可用 `Get-FileHash -Algorithm SHA256` 对照 `SHA256SUMS.txt`。
3. 两种包均需 Microsoft Edge WebView2 Runtime（缺少时从微软获取），无需另装 Python 或 Node。点击「体验试播」可离线查看画面、字幕、口型并播放本地测试音。不会启动平台监听或发布直播。

## 候选版功能

- 首次配置与旧项目导入预览、独立的画面与配置草稿、横竖屏舞台，以及 OBS 浏览器来源和场景集合导出。
- 托盘管理本地会话，区分本地启动、收到弹幕与人工确认开播。停止本地引擎不会操作 OBS 或直播伴侣。
- 用户数据保存在 `%LOCALAPPDATA%\TideCueStudio`，凭据由当前 Windows 用户加密。提供备份恢复、脱敏诊断和手动版本检查。
- 另附对应源码包；两种包均含 `THIRD_PARTY_NOTICES.md` 与 `third-party/` 许可清单。OBS、直播伴侣、监听工具、Live2D 模型/SDK、FFmpeg 及可选 ASR 需自行准备。

## 验收范围

正式发布前，须在干净的 Windows 10 22H2 x64 和 Windows 11 x64 上分别验证免安装版与安装版，并独立验证真实弹幕至直播伴侣的链路。详见仓库的发行验收记录。
