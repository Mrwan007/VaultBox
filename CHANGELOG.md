# 更新日志（CHANGELOG）

本文件记录 VaultBox 每个版本的详细更新内容、验证结果与已知限制。

> **发布约定（从 0.1.0 起生效）**：每次发布新版本，必须同时完成以下事项，缺一不可：
> 1. 在本文**最顶部**新增 `## [版本号] - YYYY-MM-DD` 小节，写明新增 / 变更 / 修复 / 安全 / 验证 / 已知限制 / 升级说明；
> 2. 同步更新 [`docs/使用说明.md`](docs/使用说明.md) 中受影响的功能说明与界面路径，并在文首更新「适用版本 / 文档更新日期」；
> 3. 同步修改版本号：Windows 桌面版 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`（当前均为 `0.1.0`）；Android `android-native/app/build.gradle.kts` 的 `versionName` / `versionCode`（当前 `0.4.0` / `4`）；
> 4. 重新执行构建与测试，并在本文件的小节中记录验证结果；`dist/`、`VaultBox.exe`、`VaultBox-Mobile.apk` 与文档保持同版本。
>
> 版本号采用语义化版本 `主版本.次版本.修订号`：功能新增升次版本，问题修复升修订号，不兼容的数据/协议变更升主版本（当前数据格式与备份格式的兼容性见各版本说明）。

---

## [0.1.0] - 2026-12-30

**发布包**

| 文件 | 版本 | 说明 |
| --- | --- | --- |
| `VaultBox.exe` | Windows 桌面版 **0.1.0** | 单文件自包含（Tauri 2 + Rust 后端 + 内嵌界面 + 浏览器扩展 + `WebView2Loader.dll`），无需安装、无需 Node.js；5,235,712 字节，SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807` |
| `VaultBox-Mobile.apk` | Android 原生版 **0.4.0**（versionCode 4） | 与 2026-12-29 构建的 APK 相同，本次无变更；签名密钥保持不变（`android/vaultbox-mobile.keystore`） |

本次是首个公开开源版本（规划中），0.1.0 汇总了此前全部桌面 / 手机功能，并在最后一轮补充了**管理员权限程序（雷神加速器 `leigod.exe` 等）的桌面自动填充支持**与**发布文档体系**。

> 以上二进制作为 GitHub Release `v0.1.0` 的附件发布；源码仓库不提交预编译的 `VaultBox.exe` / `VaultBox-Mobile.apk` 与 Android 签名密钥（`*.keystore` / `*.jks`）。

### 新增

**开源发布（MIT License + GitHub）**

- 新增根目录 `LICENSE`（MIT License）；`package.json` 与 `src-tauri/Cargo.toml` 增加 `"license": "MIT"`；`README.md`、本使用说明补充开源许可与 Releases 下载说明。
- 完善 `.gitignore`：排除 `node_modules/`、`dist/`、`src-tauri/target/`、Android / Gradle 构建产物（`.gradle`、`app/build`、`assets/index.html` 等）、机器特定的 `local.properties`、预编译的 `VaultBox.exe` / `VaultBox-Mobile.apk`、Android 签名密钥（`*.keystore` / `*.jks`）、内部开发记录 `AGENTS.md` 以及内部需求文档（`账号密码保险箱-需求文档-v0.1/v0.2/v0.3.md`）。
- 仓库发布到 GitHub 公开仓库（MIT 开源）；GitHub Release `v0.1.0` 同时提供 `VaultBox.exe` 与 `VaultBox-Mobile.apk` 下载。
- 参考 ComfyUI 的仓库发布格式补齐项目治理与协作文件：居中带头部徽章、界面截图与要点的精简 `README.md`（Features / Downloads / Installing / Troubleshooting / Contributing / Security / Community / References / License）、`CONTRIBUTING.md`、`SECURITY.md`（本地离线威胁模型与私密报告渠道）、`CODEOWNERS`、`.gitattributes`、`.github/ISSUE_TEMPLATE/{bug-report,feature-request,user-support,config}.yml`、`.github/PULL_REQUEST_TEMPLATE.md`、`.github/workflows/ci.yml`（Windows CI：前端构建 + Node 自测 + Rust 测试）；新增 `docs/开发说明.md`（架构 / 构建 / 测试 / 数据格式 / 开发约束）与 `docs/images/desktop.png` 界面截图；GitHub Release 的标题与正文格式同步为 `vX.Y.Z` 风格（What's Changed / Downloads / Full Changelog）。

**管理员权限程序的桌面自动填充（Windows）**

- 新增管理员权限目标识别：当普通权限的 VaultBox 尝试填充以管理员身份运行的目标程序（例如雷神加速器 `leigod.exe`、部分游戏客户端 / 加速器）时，Windows UIPI 会阻止跨权限访问窗口控件。VaultBox 现在会检测目标进程的权限 / 可访问性，返回 `ok:false`、`code:"elevated_target"`，并提示「「leigod.exe」正在以管理员权限运行，Windows 会阻止普通权限的 VaultBox 读取或填充它。请在 VaultBox 的「设置 → 自动填充」点击「以管理员身份重新启动 VaultBox」…」，不再误报「没有找到可填充的密码输入框」。若窗口控件读取失败且目标为高权限进程，也同样返回该提示。
- 「设置 → 自动填充」新增**「管理员权限程序（如雷神加速器、游戏客户端）」**区块：
  - 显示当前 VaultBox 是否已以管理员身份运行；
  - 未提权时提供 **「以管理员身份重新启动」** 按钮：通过 Windows `ShellExecuteW("runas")` 触发 UAC 确认，以 `--elevate-after-exit <当前进程号>` 启动新的 `VaultBox.exe`，随后当前实例通过 `exit_app` 退出；
  - 新进程启动时等待旧进程退出（最多 15 秒），并继续等待旧进程的 WebView2 子进程（`msedgewebview2.exe`）全部退出（最多 6 秒，另加 350 毫秒缓冲），再接管自动填充命名管道、`bridge.json` 与 WebView2 用户数据目录，避免新窗口挂到正在退出的旧 WebView2 上而闪退 / 无窗口；
  - 提权重启后保险库会重新锁定，需要重新解锁；退出后不会保持管理员身份；开机自启仍以普通权限启动；
  - 取消 UAC 或系统拒绝时给出明确中文错误（`已取消以管理员身份启动` 等），不会退出当前实例。
- `desktop_autofill_status` 新增 `elevated` 字段，表示当前 VaultBox 是否以管理员身份运行。
- 新增 Tauri 命令 `desktop_autofill_restart_elevated`；新增 `--elevate-after-exit <pid>` 启动参数（仅由提权重启流程写入，不属于常规启动方式）。
- 浏览器扩展桥接命名管道（`\\.\pipe\vaultbox-autofill-<id>`）现在带有显式安全描述符：仅授予 **当前用户 SID、`SYSTEM`、`Administrators`** 完全访问，并继续设置 `PIPE_REJECT_REMOTE_CLIENTS`（拒绝远程客户端）。这样 VaultBox 以管理员身份运行时，运行在普通权限下的浏览器本机消息宿主（同一个 `VaultBox.exe` 以扩展来源参数启动）仍可连接管道完成网页自动填充；其他用户或远程主机无法连接。

**自定义桌面自动填充全局快捷键**

- 「设置 → 自动填充」新增 **「全局快捷键（自定义）」** 区块：默认 `Ctrl+Alt+F`；点击当前快捷键按钮后直接按下新的组合键即可录制（`Esc` 取消），或点「默认」一键恢复 `Ctrl+Alt+F`。
- 支持 **Ctrl / Alt / Shift / Win 任意修饰键组合**（至少一个）+ **主按键 A–Z、0–9 或 F1–F24**（例如 `Ctrl+Shift+G`、`Alt+Win+F12`）；统一规范化为「Ctrl+Alt+Shift+Win+主按键」顺序显示。不支持的组合会在界面给出中文提示（缺修饰键、主按键不支持等）。
- 修改后**立即生效，无需重启**：后台热键线程注销旧组合、注册新组合（`HOT_KEY_MODIFIERS` + `MOD_NOREPEAT`），并同步更新托盘菜单文字「填充当前桌面程序（新快捷键）」和界面提示；若新组合已被其它程序或系统占用（例如 `Win+L`），界面会保存该选择并显示明确的红色/黄色警告与系统错误信息，仍可使用托盘菜单，换一个组合即可。旧组合在切换后会被释放。
- 快捷键保存在保险库设置 `settings.desktopHotkey`（随保险库加密保存 / 备份；旧保险库自动补默认值 `Ctrl+Alt+F`），重启 VaultBox 并解锁后自动应用到该实例；`settings` 默认值同步更新到 Node 后端（`server/defaults.mjs`）、Rust 后端（`src-tauri/src/defaults.rs`）、旧 Android Web 版默认值（`src/android/defaults.ts`）与 TypeScript 类型。
- 新增 Tauri 命令 `desktop_autofill_set_hotkey(hotkey)`（非法格式返回中文错误）；`shell_set_prefs` 增加第三个可选参数 `desktop_hotkey`，由前端在设置变化时调用；`desktop_autofill_status.hotkey` 返回当前（或已保存待注册）的规范化组合，`hotkeyRegistered` / `lastError` / 设置页提示行与托盘菜单文字实时反映状态。
- 新增 Rust 单元测试 `parse_hotkey_accepts_canonical_and_variants`、`parse_hotkey_rejects_invalid_inputs`（覆盖大小写/空格/别名 `Control`、`windows`、`F1–F24`、数字、规范化顺序及各类非法输入）。

**发布与使用文档**

- 新增根目录 [`CHANGELOG.md`](CHANGELOG.md)（本文件）：详细版本更新记录与发布约定。
- 新增 [`docs/使用说明.md`](docs/使用说明.md)：面向用户与开源使用者的完整功能说明，覆盖安装启动、首次建库、解锁 / 锁定 / 托盘、条目与模板、设置各项、浏览器自动填充 / 改密检测 / 登录后自动保存、桌面软件自动填充（标准控件、QQ 自绘密码框、管理员权限程序）、开机自启、备份 / 恢复、导入导出、Android 手机版、局域网同步、加密与隐私、FAQ 与已知限制。
- `README.md` 增加文档入口并同步 0.1.0 的最新功能说明；`AGENTS.md` 增加「每个版本必须更新 CHANGELOG 与使用说明」的约定。

### 0.1.0 完整功能清单（Windows 桌面版）

**保险库与安全**

- 本地加密保险库：Argon2id（`m_cost=65536` KiB、`t_cost=3`、`p_cost=1`）+ XChaCha20-Poly1305；随机 256 位数据密钥（DEK）分别由主密码 KEK 与恢复密钥 KEK 包装；修改主密码只重新包装 DEK；恢复密钥为 32 字节随机值生成的 52 位 Crockford Base32（每 4 位分组）。
- 数据文件 `%APPDATA%\com.vaultbox.app\vault.vbx`，同目录临时文件 + fsync + 原子改名写入；支持 `VAULTBOX_DATA_DIR` / `VAULTBOX_DOCUMENTS_DIR` 覆盖目录。
- 解锁方式：主密码、恢复密钥；无操作自动锁定（1 / 5 / 15 / 30 / 60 / 120 分钟，默认 15 分钟）；复制后自动清除剪贴板（5 / 10 / 15 / 20 / 30 / 60 / 120 秒或不清除，默认 20 秒）；`win` 锁屏 / 屏保 / 安全桌面立即锁定；后台保持解锁 1 / 5 / 15 / 30 分钟（默认 5 分钟）；关闭窗口默认最小化到系统托盘，托盘菜单支持显示主窗口、锁定保险库、填充当前桌面程序、退出 VaultBox。
- 严格离线：无遥测、无云同步、无在线更新 / 在线泄露检测、无账号体系；Tauri 桌面版不监听任何网络端口；唯一网络功能为同一 Wi-Fi 下手动开启的「手机同步」。

**条目与数据管理**

- 标题、用户名、密码、网址、备注、分类、标签、收藏、彩色图标、到期时间、自定义字段（文本 / 密码 / 多行 / 下拉 / 多选 / 日期 / 数字）、桌面软件绑定 `desktopProcesses`、手机 App 绑定 `autofillPackages`、密码历史 `passwordHistory`。
- 内置分类与字段模板（含游戏账号模板：游戏名称、平台、区服、角色名、UID、二级密码、绑定手机 / 邮箱、密保、恢复码、实名状态、估值等）；可新建 / 编辑 / 删除分类与模板。
- 中文与拼音搜索、筛选、排序、收藏夹、密码生成器、强度评估、回收站（还原 / 彻底删除 / 清空）、安全中心（弱密码 / 重复使用 / 旧密码检查）。
- 密码历史：手动改密、网页改密检测、网页登录自动保存 / 更新时自动写入旧密码（最新在前，最多 20 条）；编辑页可查看 / 复制 / 删除。

**外观**

- 四种完整界面风格：曜夜鎏金（默认）、晨雾纸白、极光玻璃、墨绿账簿；`设置 → 外观` 切换立即生效并保存在保险库设置中；解锁界面沿用上次风格。

**浏览器自动填充与登录自动保存（Edge / Chrome 扩展，Manifest V3）**

- `VaultBox.exe` 内嵌扩展源码（`browser-extension/`）与本机消息宿主（同一个 `VaultBox.exe`，带扩展来源参数），通过本机命名管道 `\\.\pipe\vaultbox-autofill-<id>` 通信，不开放网络端口。
- 按域名匹配自动填充登录表单（精确域名或子域名；忽略 `www.`、端口、路径）；多账号可在页面提示条「切换账号（N）」或弹窗中选择；按最近使用 / 最近更新排序；仅 `http`/`https` 顶层页面，不处理 iframe；注册 / 重置密码等新密码表单不填充。
- 改密检测：含 3 个密码框（或 2 个带 `autocomplete="current-password"`）的改密表单自动填入当前密码；提交成功（字段消失 / 清空、跳转、成功提示）后把新密码写回条目，旧密码进入密码历史，页面与 VaultBox 窗口弹出带「撤销」的通知；失败提示、8 秒超时、旧密码不一致、冲突（密码已被其他操作修改）时不写入并提示。
- **登录成功后自动保存 / 更新**（可在设置单独关闭 `loginSaveEnabled`）：登录表单提交后，只有确认登录成功才保存刚输入的账号密码；单页应用（SPA）与整页跳转均支持；验证码 / 两步验证 / 人机验证 / 注册 / 重置表单 / 过渡页不会误判为成功；同网站同用户名的新密码更新现有条目（旧密码入历史，可撤销）；不同用户名或无匹配则新建条目并按域名 / 页面标题自动分类到内置分类、带出该分类模板字段；待确认凭据仅存于 `chrome.storage.session`（按标签页隔离、25 秒有效、不落盘）；更新可撤销，新建可查看。

**桌面软件自动填充（方法 A，Windows）**

- 触发：全局快捷键（**默认 `Ctrl+Alt+F`，可在「设置 → 自动填充 → 全局快捷键（自定义）」更改，立即生效并同步托盘菜单文字**；`RegisterHotKey`，不安装键盘钩子、不记录按键）或托盘菜单「填充当前桌面程序」；设置页可查看快捷键状态 / 注册失败原因、最近前台程序、最近错误，并可触发测试填充。
- 匹配：条目 `desktopProcesses` 显式绑定（小写、补全 `.exe`，可填多个）；留空时按保存网址的品牌词自动匹配（通用进程名 `app/client/launcher/electron/chrome/msedge/explorer/node` 等不自动匹配）；显式绑定优先，按最近使用 / 最近更新 / 标题排序。
- 标准控件（Win32 / WinForms / WPF 及部分 Electron 标准输入框）：通过 Windows UI Automation `ValuePattern.SetValue` 写入；单密码框登录表单填入上方用户名 + 密码；含 ≥2 个密码框的改密表单只把当前密码填入第一个密码框。
- **QQ 等 Electron 自绘密码框**：唤醒 Chromium 渲染宿主 `Chrome_RenderWidgetHostHWND` 的无障碍树；识别类名含 `password` 的密码容器（排除忘记密码 / 强度 / 显示 / 图标等）；用 `ValuePattern` 填充上方账号输入框；将目标窗口（规范化到顶层窗口 `GetAncestor(GA_ROOT)`）切到前台并点击密码框；**确认焦点确实落在目标进程的原生 `Edit` 控件**（QQ 聚焦时会移到隐藏的 `QQEdit`）后，`Ctrl+A` + `Delete` 再以 `SendInput` 虚拟键逐字符输入密码（`VkKeyScanExW`，仅可打印 ASCII 0x20–0x7E；每 4 个字符复查焦点）；不自动点击登录 / 不按回车；失败时给出明确中文原因（含 UIPI 提示）。
- **管理员权限程序**：普通权限下识别并提示 `elevated_target`；点击「以管理员身份重新启动」并完成 UAC 后，VaultBox 可填充雷神加速器等提权程序（例如雷神加速器请切到「密码登录」页后按 `Ctrl+Alt+F`）。
- 桌面软件内改密后**不会自动回写**保险库（UI Automation 不暴露密码框内容）；请在 VaultBox 手动更新密码。设置项 `desktopAutofillEnabled`（默认 true）可整体关闭并注销快捷键。

**Windows 开机自启**

- 「设置 → 自动填充」提供「Windows 开机自启」开关：开启只写当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `VaultBox = "<当前 VaultBox.exe>" --autostart`；关闭只删除这一条值。`--autostart` 启动时隐藏主窗口到托盘并保持锁定。该设置不存入保险库、不同步手机。

**备份、恢复与导入导出**

- `.vaultbox` 自包含加密备份（魔数 `VBXBAK01` + 头部 + 密码 / 恢复密钥包装块 + DEK 加密的保险库 JSON + 明文 SHA-256 校验）；支持多备份文件夹（本地磁盘 / 移动硬盘；不支持 NAS / SMB / 映射网络驱动器）、每目标自动备份开关、防抖自动备份、定时检查、保留份数清理、待补备队列（目标暂时不可用时重试）；同盘备份提醒。
- 备份列表、手动立即备份、验证备份、从备份恢复；恢复前先「验证并预览」，已解锁时可选择**合并到当前保险库**（按 `updatedAt` 合并，较新覆盖较旧、本机独有数据保留）或**覆盖恢复**（二次确认，覆盖前自动复制现有 `vault.vbx` 到 `safety/` 作为保护副本，替换后重建后端会话并刷新界面；暂停 / 排空自动保存避免旧数据写回）。
- 导出加密备份 `.vaultbox`；导出明文 CSV / JSON（需重新验证主密码或恢复密钥，界面明确警告未加密）；CSV 导入向导（UTF-8、自动列映射、预览、跳过无法识别行）。

**手机版（Android 原生 0.4.0）与局域网同步**

- 原生 Kotlin + Jetpack Compose，`com.vaultbox.mobile`，`minSdk 24`、`targetSdk 35`；同一套 Argon2id + XChaCha20-Poly1305 加密格式与四种主题；锁定竖屏；禁止截屏 / 录屏与最近任务预览；剪贴板定时清除；退到后台 1 / 5 / 15 / 30 分钟或永不自动锁定（默认 5 分钟）。
- 系统自动填充服务（Android 8.0+）：浏览器按域名匹配、原生 App 按包名 / 显式绑定 `autofillPackages` 匹配；网页自动填充与 App 自动填充两个独立开关；锁定状态给出解锁提示（原生 App 仅对已绑定 App 提示）；改密表单自动填旧密码，通过系统保存提示完成改密检测，自动更新密码、写入密码历史并发出带「撤销」动作的本机通知；可选无障碍辅助填充（默认关闭，只处理浏览器与单密码框原生 App 登录表单）。
- 手机 ↔ 电脑同一 Wi-Fi 直连同步（协议 1）：电脑端仅在打开「手机同步」页面期间监听 `0.0.0.0:17895+` 与 UDP 17896；8 位一次性配对码（Crockford Base32，2 分钟有效，成功 / 过期 / 连续错误 5 次即更换）；Argon2id 配对 KDF + 双向 HMAC 证明 + HKDF 会话密钥 + XChaCha20-Poly1305 加密负载；按条目 `updatedAt` 合并，分类 / 模板 / 标签取并集，本机设置以电脑为准；关闭页面 / 停止 / 锁定 / 退出即停止监听；无中继、无账号、无云端。

### 修复（开发过程中并入 0.1.0 的问题修复）

- 修复桌面软件自动填充在 Windows 普通权限下对管理员权限程序误报「没有找到可填充的密码输入框」的问题：现在明确返回 `elevated_target` 并引导提权（见上）。
- 修复点击「以管理员身份重新启动」后新实例偶尔只出现托盘图标、主窗口 / WebView2 消失的启动竞态：旧实例退出时其 WebView2 浏览器进程通常还会存活数百毫秒，新实例若立即用同一用户数据目录启动会挂到正在退出的旧 WebView2 进程上；现在 `wait_for_previous_instance` 通过进程快照等待旧进程及其子进程（`msedgewebview2.exe`）退出后再继续启动。
- 修复 QQ 自绘密码框在焦点落到隐藏原生 `Edit`（`QQEdit`）时无法输入密码的问题：以顶层窗口规范化目标、点击密码框并校验焦点位于目标进程 `Edit` 后才逐字符输入（`SendInput` 虚拟键）；此前仅唤醒无障碍树无法覆盖 QQ 的 `qnt-win-password` 自绘容器。
- 修复登录自动保存中部分 SPA 在成功跳转后不触发保存的问题（验证码 / 两步验证页保留待确认凭据至最终登录成功页）；注册 / 重置表单跳过逻辑改为依据可见提交按钮文案与页面标题，避免登录页中的「注册」链接导致误跳过。
- 修复条目编辑对话框点击遮罩即关闭并丢失草稿的问题（`Modal` 新增 `dismissOnBackdrop`，条目编辑传 `false`；取消 / 关闭 / `Esc` 仍可关闭）。
- 修复密码输入框同时出现浏览器自带显示按钮与 VaultBox 自有眼睛按钮的问题（隐藏 `::-ms-reveal` / `::-ms-clear`）。
- 修复旧版主题值（`dark` / `light` / `system`）迁移到四种新主题的问题（`normalizeTheme`）。
- 修复备份 / 恢复与自动保存并发时的覆盖竞争：恢复期间暂停并排空自动保存，恢复成功后递增保存代号使在途保存失效。
- 修复自动备份在唯一启用目标与数据文件位于同一磁盘时没有提醒的问题（`backupWarning`）。
- 修复旧版本地桥接在浏览器扩展 `save_login` 时返回「不支持的操作」的问题：升级后请退出所有旧 `VaultBox.exe` 并只运行这一个 0.1.0 版本（见升级说明）。

### 安全与隐私

- 新增的提权流程只通过 Windows `runas` 启动 VaultBox 自身，不修改任何系统策略、计划任务或其它程序的设置；管理员身份不持久化。
- 桥接命名管道使用显式 DACL（当前用户 + `SYSTEM` + `Administrators`）并保留 `PIPE_REJECT_REMOTE_CLIENTS`；本机消息宿主只接受固定扩展来源 `chrome-extension://nelfdhcmfpbiclnmfagpoekpmigfdjlh/…`；`bridge.json` 含每次启动随机令牌，请求必须携带正确令牌。
- 自绘密码框回退不安装键盘钩子、不记录按键、不读取其它窗口剪贴板；只向确认聚焦的目标进程 `Edit` 发送输入；不按回车、不点击登录。
- 桌面软件自动填充从不把密码写入日志、提示框或返回值（返回结果仅含 `filledUsername` / `filledPassword` 布尔值）。
- 浏览器登录自动保存候选凭据只保存在浏览器会话内存 `chrome.storage.session`（25 秒 TTL、按标签页隔离、不落盘）；改密撤销记录只保存在 VaultBox 进程内存，锁定后清除。
- 全部测试使用隔离的数据目录与临时可执行文件副本，未触碰真实保险库。

### 验证（0.1.0 构建）

- `npm run build`：TypeScript 类型检查 + Vite 构建通过（`dist/`）。
- `npm test`（Node 后端自测，含局域网同步协议）：10 / 10 通过。
- `cargo test --lib`（Rust，ASCII 临时镜像目录）：**40 / 40** 通过（新增 `elevate_after_exit_pid` 参数解析测试与 `parse_hotkey` 合法/非法输入测试；覆盖自动填充桥、登录自动保存 / 自动分类、桌面软件填充匹配、QQ 自绘密码框判定、自定义快捷键解析、开机自启、局域网同步等）。
- Windows 桌面 E2E（真实 `VaultBox.exe` 临时副本 + 隔离保险库，`%TEMP%\vbx-e2e`）：
  - `desktop-test.mjs`：**75 / 75** 通过；
  - `browser-test.mjs`（真实 Edge 测试配置加载解压缩扩展）：**93 / 93** 通过；
  - `new-features-test.mjs`（开机自启 / 登录自动保存 / 桌面自动填充 / WinForms 测试程序 / 设置开关）：**60 / 60** 通过；
  - `qq-fallback-test.mjs`（QQ 账密登录自绘密码框：账号 + 15 个密码圆点、登录按钮可用、测试后清空）：**10 / 10** 通过；
  - `leigod-elevated-test.mjs`（雷神加速器 `leigod.exe` 管理员权限目标：`elevated:false`、绑定 `leigod.exe`、设置页管理员区块与按钮、`desktop_autofill_trigger` 返回 `elevated_target` 与中文引导提示、界面弹出提示）：**7 / 7** 通过；
  - `hotkey-custom-test.mjs`（自定义桌面自动填充快捷键：后端拒绝 `Ctrl+Alt` / `Ctrl+Alt+?`；设置页「全局快捷键（自定义）」录制按钮进入录制态；无修饰键与不支持主按键的错误提示；`Ctrl+Shift+G` 录制后保存到 `vault.vbx`、`desktop_autofill_status.hotkey` 变为 `Ctrl+Shift+G` 且 `hotkeyRegistered:true`、操作系统侧 `Ctrl+Shift+G` 被占用且旧组合被释放；保留组合 `Win+L` 报占用并显示警告框；「默认」按钮恢复 `Ctrl+Alt+F`；重启并解锁后自动应用已保存的 `Ctrl+Shift+G` 并重新注册）：**22 / 22** 通过（测试时本机另有真实 VaultBox 实例占用 `Ctrl+Alt+F`，因此默认组合初始为「被占用」警告路径，自定义组合注册与重启应用均验证通过）。
- **管理员权限程序提权的真实链路（交互式 UAC，2026-12-30 实测通过）**：在 UAC 由用户手动点「是」的条件下，对**雷神加速器 `leigod.exe`**（以管理员身份运行、登录窗口「密码登录」页，手机号与密码输入框为空）完成端到端实测：
  1. 以隔离测试保险库（`%TEMP%\vbx-e2e\lg2-data`，不触碰真实保险库）启动测试副本，在「设置 → 自动填充」点击「以管理员身份重新启动」→ UAC 确认 → 旧普通权限实例退出（`exit_app`），新管理员权限实例在旧 WebView2 子进程退出后正常启动并接管；应用自身上报 `elevated:true`。
  2. 用 UI Automation + Unicode 键盘输入（测试脚本以管理员权限运行）在重启后的实例中解锁隔离保险库；把雷神加速器窗口切到前台，按 `Ctrl+Alt+F` 触发填充。
  3. 结果：雷神加速器「手机号」输入框被填入测试号码 `13800138000`、「密码」输入框出现 15 个圆点（测试密码 `OldPass-Alpha-1`），VaultBox 右下角提示「已填充『Alpha 测试站』到 leigod.exe（13800138000）」（截图 `%TEMP%\vbx-e2e\elev-driver-filled.png`）。
  4. 过程中确认的两个现象：① 雷神加速器「手机号」输入框只接受数字（用邮箱 `alice@example.com` 作为测试用户名时手机号框拒绝该值，改用纯数字手机号即正常填入）；② WebView2 Runtime 150+ 在宿主以管理员身份运行时按安全策略忽略 `WEBVIEW2_*` 环境变量（含用于测试的 `--remote-debugging-port`），因此提权实例无法用 CDP 驱动，该测试改用 UI Automation + 模拟键盘完成（不影响任何产品功能）。
- 未纳入自动化的部分：UAC 确认框本身无法由脚本自动点击（Windows 安全桌面），需要人工点「是」；将来如接入 CI，可考虑使用非交互测试驱动或自动提权测试专用构建。
- Android 原生版 0.4.0：本次未改动 Android 源码与 APK；此前的 MuMu 模拟器（Android 12 / 15）实测结论见 `docs/使用说明.md` 第 13 节，尚未在实体手机上验证。

### 已知限制

- 桌面软件自动填充：改密后不能自动回写保险库；不自动点击登录 / 回车；自绘密码框仅支持 ASCII 密码与账密登录表单；完全自绘且没有可聚焦 `Edit` 输入框的界面无法填充；管理员权限程序需先「以管理员身份重新启动 VaultBox」并在 UAC 中确认（已实测可填充雷神加速器）；手动改密后请用新密码重新填充（对同一雷神加速器窗口重复用 UI Automation 填第二次可能遇到组件状态异常，重新打开登录窗口即可）；不在管理员权限时启动的程序需每次点一次提权重启（管理员身份不持久化）。
- 浏览器扩展：仅顶层 `http`/`https` 页面，不处理 iframe；纯前端且无 URL 变化、无明确成功 / 退出提示的 SPA 可能无法确认登录成功而不保存；浏览器扩展只支持 Windows 桌面版 `VaultBox.exe`。
- 请勿同时运行多个不同路径 / 不同版本的 `VaultBox.exe`（本机桥接管道同一时间只能由一个实例持有；旧实例可能导致 `save_login` 返回「不支持的操作」或找不到输入框）。
- 本版本未实现：TOTP 动态口令、附件、多保险库、PIN / Windows Hello、便携模式、自动键入（Auto-Type）、命令行工具（CLI）、KDBX 导入；暂无 iOS 版、macOS / Linux 桌面版；暂无安装程序（当前为单文件 EXE + 单 APK）。
- 手机版尚未在实体手机上验证（仅在 MuMu 模拟器 Android 12 / 15 实测），暂未提供 iOS 版。
- 项目采用 MIT 许可证（见 `LICENSE`）；Android APK 签名密钥（`*.keystore`）与预编译二进制不随源码仓库发布，请从 GitHub Releases 下载或自行构建签名。

### 升级说明

- 从旧开发版升级到 0.1.0：
  1. 右键系统托盘的 VaultBox 图标 →「退出 VaultBox」，并在任务管理器确认没有残留的 `VaultBox.exe`（只结束你自己的 VaultBox 进程；浏览器扩展按需拉起的本机宿主子进程会自行退出）。
  2. 用新的 `VaultBox.exe` 覆盖旧文件并启动（单文件自包含）。
  3. 启动并解锁后，在「设置 → 自动填充」点击一次 **「注册桥接并导出扩展」** 刷新扩展文件与本机消息宿主路径，然后到 `edge://extensions` / `chrome://extensions` 重新加载 VaultBox 扩展。
  4. 数据文件 `vault.vbx` 与 `.vaultbox` 备份格式保持兼容，无需迁移；首次启动会自动释放新的 `WebView2Loader.dll` 到数据目录。
- 需要使用管理员权限程序（如雷神加速器）时：升级后在「设置 → 自动填充 → 管理员权限程序」点击「以管理员身份重新启动」，在 UAC 中点「是」，重新解锁保险库后即可填充。
- Android 0.4.0 APK 本次无变更，无需重装。

---

## [0.4.0] - 2026-12-29（Android 原生版，当前 `VaultBox-Mobile.apk`）

Android 原生版使用独立版本号；APK 与同一天的 Windows 桌面功能更新分开发布。

- 原生 Kotlin + Jetpack Compose 重写（`android-native/`，`com.vaultbox.mobile`，`minSdk 24`、`targetSdk 35`），替代早期 WebView 壳（`android/` 保留为兼容 / 回退）。
- 系统自动填充服务 `VaultAutofillService`：网页按域名、原生 App 按包名 / 显式绑定 `autofillPackages` 自动填充登录与改密表单；`SaveInfo` 使用 `FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE` 处理 Chrome 不规则提交；改密成功后自动更新密码、旧密码进入密码历史（最多 20 条）并发出带「撤销」的通知。
- 可选无障碍辅助填充 `VaultAccessibilityService`（默认关闭）：浏览器与单密码框原生 App 登录表单的悬浮填充条；锁定时对已绑定 App 提供解锁引导。
- 独立开关「网页自动填充」与「App 自动填充」；后台自动锁定 1 / 5 / 15 / 30 分钟或永不；锁定清除内存撤销记录与通知；截屏防护；`FLAG_SECURE`。
- 四种界面主题、密码历史界面、条目编辑器「选择自动填充 App」选择器（manifest `<queries>` 声明 launcher intent）、通知权限请求。
- 同一 Wi-Fi 局域网直连同步客户端（UDP 自动发现 + 8 位配对码 + 双向 HMAC + XChaCha20-Poly1305）。

---

## 历史里程碑（首次公开发布前的开发记录）

> 以下为 0.1.0 之前功能上线顺序的整理，详细说明已并入上方 0.1.0 完整功能清单与 [`docs/使用说明.md`](docs/使用说明.md)。

- **2026-12-29（桌面）**：新增 Windows 开机自启（`autostart.rs`，只写 `HKCU\...\Run` 的 `VaultBox` 值）；新增浏览器登录成功后自动保存 / 更新账号（`save_login`，自动分类、模板字段、会话内存待确认、更新可撤销）；新增桌面软件自动填充方法 A（`desktop.rs`，`Ctrl+Alt+F` 全局快捷键 + 托盘菜单 + WinForms / UIA 填充）；随后补充 QQ 等 Electron 自绘密码框回退（渲染宿主唤醒 + 焦点校验 + 虚拟键输入），Rust 测试增至 37 项；修复条目编辑遮罩关闭与浏览器自带密码显示按钮问题。
- **2026-12-29（Android）**：构建并签名 Android 原生版 0.4.0 APK（`VaultBox-Mobile.apk`），在 MuMu 模拟器上验证自动填充、改密检测、撤销、双开关与局域网同步。
- **2026-12 中下旬**：新增四种界面主题（曜夜鎏金 / 晨雾纸白 / 极光玻璃 / 墨绿账簿）；密码历史、桌面 / 手机改密与登录自动保存写入历史；Android 原生版与系统自动填充；同一 Wi-Fi 局域网同步（协议 1，Node / Rust / Android 三端一致）；系统托盘、后台保持解锁与锁屏自动锁定。
- **2026-12 上中旬**：初版本地保险库（Argon2id + XChaCha20-Poly1305、DEK + 恢复密钥、`vault.vbx` 原子写入）、分类与自定义字段模板、密码生成器、回收站、安全中心、`.vaultbox` 加密备份 / 验证 / 恢复 / 多目标自动备份、CSV / JSON 导入导出、Node 本地服务与 Tauri 原生壳双后端（命令名、参数、返回结构与错误文案一致）、`third_party/webview2-com-sys` 补丁与单文件 `VaultBox.exe` 构建流程。

---

*格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的「新增 / 变更 / 修复 / 安全」分类；版本号遵循语义化版本约定。*
