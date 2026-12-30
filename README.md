<div align="center">

# VaultBox

**纯本地、离线、强加密的账号密码保险箱（Windows + Android）。**

[![License](https://img.shields.io/github/license/Mrwan007/VaultBox?style=flat)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Mrwan007/VaultBox?style=flat&sort=semver)](https://github.com/Mrwan007/VaultBox/releases)
[![Downloads](https://img.shields.io/github/downloads/Mrwan007/VaultBox/total?style=flat)](https://github.com/Mrwan007/VaultBox/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-2ea44f?style=flat)](#manual-install)

<img width="1320" alt="VaultBox 桌面版界面" src="docs/images/desktop.png" />

</div>

VaultBox 是一款本地优先、严格离线的账号密码保险箱：电脑版（Windows）和手机版（Android）的数据各自加密保存在本机，**不联网、不上传、无遥测、无云同步、无在线更新**；需要时可在同一 Wi-Fi 下由你手动开启点对点直连同步。以「分类 + 自定义字段模板」管理复杂账号（尤其是游戏账号），以「本地加密备份 + 可验证恢复」保障数据安全。

- 本地加密保险库：Argon2id（64 MiB / t=3 / p=1）+ XChaCha20-Poly1305；主密码与 52 位恢复密钥分别包装同一个随机 256 位数据密钥（DEK），改主密码只重新包装 DEK。
- 电脑版为单文件 `VaultBox.exe`（Tauri 2 + Rust 后端 + 内嵌界面，免安装、无需 Node.js）；手机版为原生 Kotlin + Jetpack Compose APK，与电脑版同一套加密格式与四种界面风格。
- 浏览器自动填充（Edge / Chrome 扩展）：按域名填充、改密检测并自动更新密码（可撤销）、**登录成功后自动保存 / 更新**账号并自动分类。
- 桌面软件自动填充：全局快捷键（默认 `Ctrl+Alt+F`，**可自定义**）+ 托盘菜单；支持标准 Win32 / WinForms / WPF / Electron 输入框、**QQ 自绘密码框**以及**管理员权限程序（如雷神加速器）**。
- 本地加密备份 `.vaultbox`、多目标自动备份、验证 / 合并 / 覆盖恢复（恢复前安全副本）、CSV / JSON 导入导出。
- 同一 Wi-Fi 局域网直连手机同步：8 位一次性配对码 + 双向 HMAC + XChaCha20-Poly1305；仅手动开启期间运行，关闭 / 锁定 / 退出即停止（无中继、无账号、无云端）。

## Features

- **保险库与安全**：主密码 / 恢复密钥双凭据解锁；Argon2id + XChaCha20-Poly1305；原子写入；无操作自动锁定、后台保持解锁、Windows 锁屏立即锁定、剪贴板定时清除；`vault.vbx` 单文件密文。
- **条目管理**：分类 + 自定义字段模板（内置 11 个分类与 11 个模板，游戏账号模板含区服、角色、UID、二级密码、绑定手机 / 邮箱、恢复码等 18 个字段）；标签、收藏、到期提醒、中文 / 拼音搜索、密码生成器与强度评估、回收站、安全中心。
- **密码历史**：手动改密、网页改密检测、网页登录自动保存 / 更新时旧密码自动入历史（最新在前，最多 20 条，随保险库加密保存 / 同步 / 备份）。
- **浏览器自动填充**：按域名匹配、多账号切换、改密检测与自动撤销、登录后自动保存 / 更新与自动分类；待确认凭据只保存在浏览器会话内存（`chrome.storage.session`，25 秒 TTL，不落盘）。
- **桌面软件自动填充**：UI Automation 写入标准输入框（登录填用户名 + 密码；改密表单只填当前密码）；QQ 等自绘密码框在确认焦点后模拟键盘输入（ASCII 密码，不自动点登录）；管理员权限程序支持「以管理员身份重新启动 VaultBox」；不安装键盘钩子、不记录按键。
- **系统集成**：Windows 开机自启（仅当前用户 `HKCU\...\Run` 的 `VaultBox` 单值，`--autostart` 隐藏到托盘）；系统托盘；关闭窗口最小化到托盘；自定义桌面自动填充快捷键并同步托盘菜单文字。
- **备份与迁移**：`.vaultbox` 自包含加密备份（密码或恢复密钥可验证 / 恢复）；多备份文件夹、防抖自动备份、保留份数、同盘提醒；恢复支持验证预览、合并到当前保险库或覆盖恢复（`safety/` 保护副本）。
- **界面主题**：曜夜鎏金 / 晨雾纸白 / 极光玻璃 / 墨绿账簿。
- **手机版（Android 0.5.3）**：系统自动填充服务（https 网页 + App）、改密检测与**登录成功后自动保存 / 更新账号**（系统保存提示 + 自动分类 + 新建 / 更新均可撤销）、精确通知状态与权限引导、可选无障碍辅助填充（默认关闭；`http://` 页面及夸克 / UC / 自带浏览器等不接入系统自动填充时使用；0.5.2 修复系统候选弹窗遮挡导致小条不显示，0.5.3 支持点击用户名 / 账号输入框触发并扩展浏览器兼容）、后台自动锁定、截屏防护；条目可绑定 `autofillPackages`。
- **局域网同步**：`server/lansync.mjs`、`src-tauri/src/lansync.rs`、`android-native` 三端同一协议，按条目 `updatedAt` 合并，分类 / 模板 / 标签取并集。

## Downloads

| 产品 | 获取方式 |
| --- | --- |
| **Windows 桌面版（0.1.0）** | [GitHub Releases](https://github.com/Mrwan007/VaultBox/releases) 下载 `VaultBox.exe`（单文件，免安装；需要系统自带 WebView2 Runtime，Win11 默认已装） |
| **Android 手机版（0.5.3）** | [GitHub Releases](https://github.com/Mrwan007/VaultBox/releases) 下载 `VaultBox-Mobile.apk`（Android 7.0+，需允许安装未知来源应用；可与 0.4.0 / 0.4.1 / 0.5.0 / 0.5.1 / 0.5.2 直接覆盖升级） |
| **网页本地服务模式（开发 / 免编译）** | 安装 Node.js 24.7+ 后运行 `npm start`，在 Edge / Chrome 应用窗口中打开（仅保存设置与保险库本体；浏览器扩展桥接 / 桌面自动填充 / 开机自启仅 `VaultBox.exe` 提供） |
| **源码构建** | 见下方 [Manual install](#manual-install) 与 [docs/开发说明.md](docs/开发说明.md) |

## Installing

### 下载已打包版本（推荐）

1. 打开 [GitHub Releases](https://github.com/Mrwan007/VaultBox/releases)，下载 `VaultBox.exe`（Windows）或 `VaultBox-Mobile.apk`（Android）。
2. Windows：把 `VaultBox.exe` 放到任意本地文件夹双击启动即可（单文件自包含，无需 Node.js 或附带 DLL）。首次运行会在 `%APPDATA%\com.vaultbox.app` 创建数据目录并释放 `WebView2Loader.dll`。
3. Android：把 APK 传到手机安装（需允许安装未知来源应用）。
4. 首次启动按向导设置保险库名称、主密码（至少 10 个字符），**抄写并离线保存恢复密钥**（只在屏幕上显示一次），并完成首次本地加密备份。
5. 升级与使用注意：只运行一个 `VaultBox.exe` 实例；升级请先退出旧版（托盘右键 →「退出 VaultBox」）再覆盖；浏览器扩展 / 桌面自动填充的首次配置见 [docs/使用说明.md](docs/使用说明.md)。

### Manual install

环境要求：Windows 10/11 x64、**Node.js 24.7 或更新版本**（本地后端使用内置 `crypto.argon2Sync`）；重新打包 EXE 需要 Rust 工具链（当前使用 `x86_64-pc-windows-gnu`，脚本会自动处理 ASCII 临时目录镜像与 `third_party/webview2-com-sys` 补丁）；构建 Android 原生版需要 JDK 17、Gradle 与 Android SDK。

```bash
git clone https://github.com/Mrwan007/VaultBox.git
cd VaultBox
npm install
npm run build
npm start
```

更多命令：

```bash
npm run server                  # 仅启动本地服务（127.0.0.1:17890，不打开窗口）
npm run dev                     # 仅前端 Vite 开发服务器（需另开终端 npm run server）
npm test                        # Node 后端自测（10 项）
npm run test:rust               # Rust 后端测试（40 项，需 ASCII 路径镜像，见 docs/开发说明.md）
```

Windows 单文件 EXE：双击根目录 `打包 VaultBox.exe.cmd`（Tauri release，输出 `VaultBox.exe` 到根目录）。  
Android 原生 APK：在 `android-native/` 下使用 Gradle 执行 `assembleRelease`，输出复制为 `VaultBox-Mobile.apk`（签名密钥 `*.keystore` 不随仓库发布，请使用自己的密钥）。详细的架构、目录结构、构建与测试说明见 [docs/开发说明.md](docs/开发说明.md)。

## Troubleshooting

- **浏览器扩展登录成功但提示保存失败（「不支持的操作」）**：通常是同时运行了新旧两个 `VaultBox.exe`，旧实例占用了自动填充桥接。退出所有旧实例，只启动一个最新版，然后在「设置 → 自动填充」重新点「注册桥接并导出扩展」并刷新扩展。
- **浏览器扩展提示已锁定 / 未运行 / 没有响应**：解锁 VaultBox 或启动 `VaultBox.exe`；确认在「设置 → 自动填充」注册过桥接；后台保持解锁时间内窗口隐藏不影响扩展使用。
- **QQ 自绘密码框填不了**：确认 QQ 在「账密登录」页（不是扫码 / 短信登录）、条目已绑定 `qq.exe`、保险库已解锁、桌面自动填充已开启、密码只含英文数字与常见符号；填充后自己点「登录」（不会自动按回车 / 点登录）。
- **雷神加速器提示「正在以管理员权限运行」**：在「设置 → 自动填充 → 管理员权限程序」点「以管理员身份重新启动」，在 UAC 点「是」，重新解锁保险库；雷神先切到「密码登录」页，条目用户名填绑定手机号（该输入框只接受数字）。
- **全局快捷键不生效**：可能被其它程序或系统占用（设置页会显示警告原因）；到「设置 → 自动填充 → 全局快捷键（自定义）」换一个组合（如 `Ctrl+Shift+F`），或使用托盘菜单「填充当前桌面程序」。
- **忘记主密码**：用恢复密钥解锁后到「设置 → 安全」修改主密码；两者都丢失则无法恢复，只能从之前有效的 `.vaultbox` 备份恢复。
- 更多 FAQ 与已知限制见 [docs/使用说明.md](docs/使用说明.md) 第 16、17 节。

## Contributing

欢迎参与贡献！提问、反馈、提交 Issue 与 Pull Request 的方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交 Bug 前请阅读 [SECURITY.md](SECURITY.md) 的威胁模型；安全漏洞请走私密报告渠道，不要公开开 Issue。

## Security

VaultBox 严格本地离线：没有遥测、云同步、在线更新 / 在线泄露检测或账号系统；电脑版不监听任何 TCP 端口，浏览器扩展仅通过本机命名管道通信；唯一网络功能是同一 Wi-Fi 下手动开启的局域网直连手机同步。安全问题请按 [SECURITY.md](SECURITY.md) 私密报告，不要在公开 Issue 中披露细节。

## Community

- 问题反馈与讨论：[GitHub Issues](https://github.com/Mrwan007/VaultBox/issues)
- 功能建议与使用问题：请使用对应的 Issue 模板（Feature Request / User Support）
- 更新与发布：Watch / Star 本仓库，或查看 [Releases](https://github.com/Mrwan007/VaultBox/releases)

## References

| Resource | Link |
| --- | --- |
| 使用说明（完整教程 / FAQ / 已知限制） | [docs/使用说明.md](docs/使用说明.md) |
| 开发说明（架构 / 构建 / 目录 / 数据格式） | [docs/开发说明.md](docs/开发说明.md) |
| 更新日志 | [CHANGELOG.md](CHANGELOG.md) |
| 下载（Releases） | https://github.com/Mrwan007/VaultBox/releases |
| 问题反馈（Issues） | https://github.com/Mrwan007/VaultBox/issues |
| 贡献指南 | [CONTRIBUTING.md](CONTRIBUTING.md) |
| 安全策略 | [SECURITY.md](SECURITY.md) |
| 界面风格预览（本地静态页） | [previews/index.html](previews/index.html) |
| Android 手机版源码 | [android-native/](android-native/) |
| 浏览器扩展源码 | [browser-extension/](browser-extension/) |
| 许可证（MIT） | [LICENSE](LICENSE) |

## License

本项目采用 [MIT License](LICENSE) 开源（Copyright (c) 2026 Mrwan007），可自由使用、修改、分发与商用，请保留版权与许可声明。
