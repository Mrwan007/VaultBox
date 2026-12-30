# 更新日志（CHANGELOG）

本文件记录 VaultBox 每个版本的详细更新内容、验证结果与已知限制。

> **发布约定（从 0.1.0 起生效）**：每次发布新版本，必须同时完成以下事项，缺一不可：
> 1. 在本文**最顶部**新增 `## [版本号] - YYYY-MM-DD` 小节，写明新增 / 变更 / 修复 / 安全 / 验证 / 已知限制 / 升级说明；
> 2. 同步更新 [`docs/使用说明.md`](docs/使用说明.md) 中受影响的功能说明与界面路径，并在文首更新「适用版本 / 文档更新日期」；
> 3. 同步修改版本号：Windows 桌面版 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`（当前均为 `0.1.0`）；Android `android-native/app/build.gradle.kts` 的 `versionName` / `versionCode`（当前 `0.5.3` / `9`）；
> 4. 重新执行构建与测试，并在本文件的小节中记录验证结果；`dist/`、`VaultBox.exe`、`VaultBox-Mobile.apk` 与文档保持同版本。
>
> 版本号采用语义化版本 `主版本.次版本.修订号`：功能新增升次版本，问题修复升修订号，不兼容的数据/协议变更升主版本（当前数据格式与备份格式的兼容性见各版本说明）。

---

## [0.1.0] - 2026-12-30

**发布包**

| 文件 | 版本 | 说明 |
| --- | --- | --- |
| `VaultBox.exe` | Windows 桌面版 **0.1.0** | 单文件自包含（Tauri 2 + Rust 后端 + 内嵌界面 + 浏览器扩展 + `WebView2Loader.dll`），无需安装、无需 Node.js；5,235,712 字节，SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807` |
| `VaultBox-Mobile.apk` | Android 原生版 **0.5.3**（versionCode 9） | 2026-12-31 更新：**无障碍辅助填充现在点击用户名 / 账号输入框也会弹出小条**（仅限单密码框登录表单）；**扩展浏览器兼容**（大小写不敏感、`*.browser` 类系统浏览器自动识别、新增 Honor / ColorOS / OPlus / 搜狗 / 360 / Google App 等包名；地址栏无法按 ID 识别时扫描 WebView 之外的原生工具栏文本获取域名）；包含 0.5.2 的弹窗遮挡修复与 0.5.x 全部功能；10,041,163 字节，SHA-256 `91C8D02A39B448DF8CC70588BAE00B178F30B8931150B38594BB0B6479706BB3`；详见下方 `[0.5.3]` 小节 |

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

**手机版（Android 原生 0.5.3）与局域网同步**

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
- Android 原生版 0.5.3：见下方 `[0.5.3] - 2026-12-31` 小节（无障碍辅助填充支持点用户名输入框触发、扩展浏览器兼容；包含 0.5.2 弹窗遮挡修复、0.5.1 网页兼容性指引与 0.5.0 登录自动保存 / 通知修复；同一签名可直接覆盖 0.4.0 / 0.4.1 / 0.5.0 / 0.5.1 / 0.5.2）；此前的 MuMu 模拟器（Android 12 / 15）实测结论见 `docs/使用说明.md` 第 13 节，尚未在实体手机上验证。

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
- Android 原生版已同步更新为 **0.5.3**（同一签名，`VaultBox-Mobile.apk` 可直接覆盖安装 0.4.0 / 0.4.1 / 0.5.0 / 0.5.1 / 0.5.2；更新内容见 `[0.5.3]` 小节）；Windows 桌面版 `VaultBox.exe` 仍为 0.1.0，无需重新下载。

---

## [0.5.3] - 2026-12-31（Android 原生版，当前 `VaultBox-Mobile.apk`）

针对用户 0.5.2 实测反馈「只对 Google / Chrome / Edge 有效，且只有点密码框才弹小条，点账号 / 用户名输入框没反应」的更新。

### 变更 / 改进

- **点击用户名 / 账号输入框也会弹出辅助填充小条**：`onLoginFieldFocused` 不再只接受密码框——当页面是单密码框登录表单（`pwNodes.size == 1`），且当前聚焦的是紧邻密码框之前的账号 / 用户名输入框（`usernameForPassword` 排除搜索框与地址栏）时，同样显示小条；点账号后仍由 `fillFromOverlay` 同时填入用户名与密码。若焦点移到搜索框、地址栏或其他无关输入框，小条会隐藏。原生 App 的单密码框登录表单同样适用。
- **扩展浏览器兼容范围**：
  - 浏览器包名判断改为大小写不敏感（修复 `com.UCMobile` 等大小写差异），并自动把包名包含 `browser` / `chrome` / `chromium` / `firefox` 的应用视为浏览器（覆盖荣耀 `com.hihonor.browser`、ColorOS / OPlus、搜狗、360、传音等系统浏览器）；新增 `com.google.android.googlequicksearchbox`（Google App）、`com.miui.browser`、`com.coloros.browser`、`com.oplus.browser`、`com.ucmobile.intl`、`com.baidu.searchbox`、`com.sogou.browser`、`com.qihoo.browser` 等包名。
  - 地址栏 / 域名识别新增**原生工具栏扫描回退**（`findHostByScanningWindow`）：按已知地址栏 ID 找不到域名时，遍历浏览器窗口（以及同包名的其他应用窗口）中 **WebView 子树之外** 的原生节点，优先从地址栏 / 标题类节点读取，其次读取窗口顶部 30% 或底部 20% 区域内可解析为主机的文本；跳过 WebView 页面内容，避免把页面文字当成域名。用于夸克、UC、手机自带浏览器等自定义工具栏。
  - 密码框识别在 `isPassword` / `inputType` 之外增加 `hintText` / `contentDescription` 含 `password` / `密码` 的判断（排除同时含用户名 / 账号 / 邮箱 / 手机等字样的输入框），兼容不设置 `isPassword` 的浏览器输入框。
- 版本号：`versionName 0.5.2` / `versionCode 8` → **`0.5.3` / `versionCode 9`**；包名 `com.vaultbox.mobile`、`minSdk 24`、`targetSdk 35` 不变，沿用同一签名密钥（证书 SHA-256 `b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`），0.4.0 / 0.4.1 / 0.5.0 / 0.5.1 / 0.5.2 均可直接覆盖升级。
- 包含 0.5.2（系统自动填充候选弹窗 / 输入法成为活动窗口时小条不显示的修复）、0.5.1（网页兼容性说明与地址栏文本解析）、0.5.0（登录自动保存 / 更新、通知权限修复）的全部内容。

### 说明

- 开启无障碍辅助填充是 `http://` 网站与不接入系统自动填充的浏览器的必要前提（系统自动填充服务在这些场景不会被浏览器调用）；`https://` 网站仍推荐使用系统自动填充服务（Chrome 135+ 需开启「使用其他服务自动填充」），可获得自动填充候选与登录保存提示。
- 无障碍辅助填充依然只填已保存凭据，不读取新输入密码，因此 `http://` 网站不提供登录自动保存。

### 验证

- 在 `android-native/` 使用 Gradle 8.11.1（JDK 17、Android SDK 35、`assembleRelease --offline`）构建并签名成功。
- `apksigner verify --print-certs`：签名校验通过，证书 SHA-256 与 0.4.0 一致（`b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`）；APK 10,041,163 字节，SHA-256 `91C8D02A39B448DF8CC70588BAE00B178F30B8931150B38594BB0B6479706BB3`。
- `aapt dump badging`：`package com.vaultbox.mobile`、`versionCode 9`、`versionName 0.5.3`、`minSdk 24`、`targetSdk 35`。
- MuMu 模拟器 Android 12 实测：
  1. 开启辅助填充（无障碍）后，在 WebView 测试页（`http://localhost:18434/login`）**点用户名输入框**（未点密码框）→ 顶部 VaultBox 小条出现（`dumpsys accessibility` 可见 `TYPE_ACCESSIBILITY_OVERLAY` 窗口 `[537,108][1062,295]`）。
  2. 在原生测试 App（`com.example.vbxtestapp`）**点用户名输入框** → 小条出现（`[537,108][1062,350]`）；点小条第一行账号后用户名与密码成功写入输入框（`alice@example.comNewPass-456` + 密码圆点）。
  3. 0.5.2 → 0.5.3 覆盖安装成功。
- 未在实体手机上验证；夸克 / UC / 手机自带浏览器的实际工具栏节点与 `ACTION_SET_TEXT` 写入能力需在实体手机上进一步确认（本轮仅通过模拟器 WebView 与原生测试 App 验证了用户名框触发、窗口定位与小条填充逻辑）。

### 已知限制

- 不同厂商浏览器的地址栏与 WebView 节点结构差异较大；若某浏览器不向无障碍服务暴露地址栏文本、密码框节点或不允许 `ACTION_SET_TEXT` 写入，辅助填充仍可能无法工作（会给出提示或不出小条）。
- `http://` 页面与仅靠辅助填充的场景不支持登录自动保存；`https://` 页面在 Chrome 等浏览器中需开启「使用其他服务自动填充」才能触发系统保存提示。
- 尚未在实体手机上验证。

### 升级说明

- 0.5.2 / 0.5.1 / 0.5.0 / 0.4.x 用户直接覆盖安装 `VaultBox-Mobile.apk`（0.5.3，versionCode 9）即可，数据与设置不变。
- 升级后在浏览器登录页点击 **用户名 / 账号输入框** 或 **密码输入框** 都会弹出 VaultBox 小条（需保持「辅助填充（无障碍）」已开启）。
- Windows 桌面版 `VaultBox.exe` 仍为 0.1.0（SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807`），本次无需重新下载。

---

## [0.5.2] - 2026-12-31（Android 原生版）

修复用户反馈「已开启无障碍辅助填充，但在浏览器里点密码框后顶部小条不出现」的问题。

### 修复

- **无障碍辅助填充在系统自动填充候选弹窗 / 输入法成为活动窗口时不显示**：此前 `VaultAccessibilityService` 通过 `rootInActiveWindow` 获取当前窗口并查找密码框；当点按密码框后系统「自动填充选项」候选弹窗（或输入法窗口）成为活动窗口时，`rootInActiveWindow` 返回的是弹窗而不是浏览器窗口，导致查不到密码框而直接隐藏小条。现在新增 `appRootFor(pkg, windowId)`：通过 `AccessibilityService.windows`（已声明 `flagRetrieveInteractiveWindows`）按包名与窗口 ID 定位浏览器 / 应用自身的 `TYPE_APPLICATION` 窗口（优先事件来源窗口、聚焦 / 活动窗口，其次面积最大），再在该窗口内查找密码框、地址栏与账号填充目标；`fillFromOverlay` 同样改用该窗口根节点。
- **事件来源为空或只有内容变化事件时不触发**：新增 `checkFocusedPassword(pkg, windowId)`，通过 `findFocus(FOCUS_INPUT)`（回退扫描 `isFocused` 的可编辑节点）确认当前焦点是否为密码框；在 `TYPE_VIEW_FOCUSED` / `TYPE_VIEW_CLICKED` 的 `event.source` 为空时也会回查焦点。
- 无障碍服务事件类型新增 `typeWindowContentChanged`：当浏览器只上报内容变化（部分浏览器 / 新系统在 Web 密码框获得焦点时如此）时，做 180ms 防抖后检查当前焦点是否为密码框并显示小条。
- 忽略系统包 `android`（自动填充候选弹窗）与 `com.android.systemui` 的无障碍事件，避免系统弹窗的窗口事件把刚显示的小条隐藏。

### 变更

- 版本号：`versionName 0.5.1` / `versionCode 7` → **`0.5.2` / `versionCode 8`**；包名 `com.vaultbox.mobile`、`minSdk 24`、`targetSdk 35` 不变，沿用同一签名密钥（证书 SHA-256 `b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`），0.4.0 / 0.4.1 / 0.5.0 / 0.5.1 均可直接覆盖升级。
- 包含 0.5.1 的全部内容（设置页「网页登录没反应？先看这里」兼容性说明、地址栏文本解析改进）与 0.5.0 的登录自动保存 / 更新、通知权限修复。

### 关于「给手机浏览器装插件」

- Android 上的 Chrome、Edge、夸克、UC、手机自带浏览器等 **不支持安装任意浏览器扩展**（Chrome / Edge Android 无扩展机制，夸克 / UC 也不支持标准 WebExtension）；且桌面版 `browser-extension/` 依赖 Windows 本机消息宿主（`nativeMessaging`）与 `VaultBox.exe` 的命名管道，Android 浏览器没有 `nativeMessaging`，无法直接复用。Firefox Android / Kiwi 等少数支持扩展的浏览器只覆盖极少数用户，且需要另做本地通信与扩展分发（AMO 签名 / 自定义集合），不能解决主流浏览器的需求。因此手机端仍采用「标准自动填充服务（https / App）+ 无障碍辅助填充（http 页面与不接入系统自动填充的浏览器）」的方案。

### 验证

- 在 `android-native/` 使用 Gradle 8.11.1（JDK 17、Android SDK 35、`assembleRelease --offline`）构建并签名成功。
- `apksigner verify --print-certs`：签名校验通过，证书 SHA-256 与 0.4.0 一致（`b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`）；APK 10,041,163 字节，SHA-256 `9E8FC93CBC9203D585D76F6A28E248F8E0B93A9A7F4CE9397A772A234822C2DC`。
- `aapt dump badging`：`package com.vaultbox.mobile`、`versionCode 8`、`versionName 0.5.2`、`minSdk 24`、`targetSdk 35`。
- MuMu 模拟器 Android 12 实测：
  1. 开启 VaultBox 辅助填充（无障碍）后，在 WebView 测试页（`http://localhost:18434/login`）点按密码框：系统「自动填充选项」弹窗成为活动窗口（`dumpsys accessibility` 显示 Active Window 为 `自动填充选项`）的情况下，VaultBox 顶部小条仍然出现（`TYPE_ACCESSIBILITY_OVERLAY` 窗口，`dumpsys accessibility` 可见）；修复前同一场景小条不出现。
  2. 在原生测试 App（`com.example.vbxtestapp`）点按密码框，小条出现（同时系统候选弹窗也在）；点小条里的账号后用户名与密码成功写入输入框（`alice@example.comNewPass-456` + 密码圆点）。
  3. 0.5.1 → 0.5.2 覆盖安装成功；设置页「网页登录没反应？先看这里」兼容性区块正常显示。
- 未在实体手机上复测（本机无实体 Android 手机）；Chrome / 夸克 / UC 等浏览器上的辅助填充节点写入依赖各浏览器对 `ACTION_SET_TEXT` 的支持，WebView 测试页的虚拟输入框不支持 `ACTION_SET_TEXT`（属于 WebView 自身限制，Chrome 等浏览器通常支持）。

### 已知限制

- `http://`（非安全上下文）页面在 Chrome / Edge 等浏览器中不会触发系统自动填充与保存提示；只能通过无障碍辅助填充手动填入已保存的用户名和密码，改密后需手动更新 VaultBox。
- 无障碍辅助填充依赖浏览器暴露的地址栏与密码框节点；若浏览器不暴露地址栏文本、密码框节点或不允许 `ACTION_SET_TEXT` 写入，可能仍无法填充。
- 尚未在实体手机上验证。

### 升级说明

- 0.5.1 / 0.5.0 / 0.4.x 用户直接覆盖安装 `VaultBox-Mobile.apk`（0.5.2，versionCode 8）即可，数据与设置不变。
- 升级后如辅助填充服务在系统设置中被关闭，请到「设置 → 自动填充 → 可选：辅助填充（无障碍）」重新开启，然后在浏览器登录页点密码框，顶部会出现 VaultBox 小条。
- Windows 桌面版 `VaultBox.exe` 仍为 0.1.0（SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807`），本次无需重新下载。

---

## [0.5.1] - 2026-12-31（Android 原生版）

Android 原生版使用独立版本号。本版本针对用户反馈「手机浏览器访问网站登录时既不自动填充，也不弹出保存提示」补充兼容性说明并改进无障碍辅助填充适配；核心原因与处理方式如下：

- **原因 1（http:// 网站）**：Chrome / Edge 等 Chromium 内核浏览器只对 `https://`（或 localhost 等安全上下文）页面开放第三方自动填充。访问 `http://` 页面时浏览器不会把表单交给系统自动填充服务，因此 VaultBox 既收不到填充请求，也不会弹出「保存到 VaultBox？」提示——这是浏览器的安全限制，无法通过权限或设置绕过。
- **原因 2（Chrome 135+）**：Chrome 135 及以上版本默认只使用自带密码管理工具；需要在 Chrome「设置 → 自动填充服务」中选择「使用其他服务自动填充」后，https 页面才会把表单交给 VaultBox。
- **原因 3（夸克 / UC / 手机自带浏览器等）**：多数不接入 Android 系统自动填充服务，不会出现 VaultBox 候选。
- **处理方式**：`http://` 页面或不支持系统自动填充的浏览器，请开启「设置 → 自动填充 → 可选：辅助填充（无障碍）」；聚焦密码框后屏幕顶部会出现 VaultBox 小条，点按账号即可填入用户名和密码（对 http / https 均有效）。辅助填充不能读取页面上新输入的密码，因此 `http://` 网站不支持登录自动保存；在 http 网站改密后请在 VaultBox 中手动更新密码。

### 变更

- 版本号：`versionName 0.5.0` / `versionCode 6` → **`0.5.1` / `versionCode 7`**；包名 `com.vaultbox.mobile`、`minSdk 24`、`targetSdk 35` 不变，沿用同一签名密钥（证书 SHA-256 `b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`），0.4.0 / 0.4.1 / 0.5.0 均可直接覆盖升级。
- 「设置 → 自动填充」新增 **「网页登录没反应？先看这里」** 兼容性说明区块，明确列出：① 只支持 `https://` 页面；② Chrome 135+ 需开启「使用其他服务自动填充」；③ 夸克 / UC / 手机自带浏览器需使用辅助填充；④ 辅助填充不提供登录自动保存，http 网站改密后需手动更新。
- 更新「可选：辅助填充（无障碍）」区块说明，注明适用于 `http://` 网站与不支持系统自动填充的浏览器。

### 修复 / 改进

- 无障碍辅助填充的地址栏识别改为 `extractHostFromAddressText`：可处理带去前后缀的地址栏文本（例如「不安全 | example.com」、带路径的完整 URL），并拒绝把「搜索或输入网址」等占位文本当作域名；新增 `urlbar`、`search_bar`、`address_text`、`browser_url`、`url_bar_text`、`urlbar`、`omnibox` 等常见地址栏资源 ID，并扩展可编辑地址栏的 ID 匹配（`address` / `search_bar` / `urlbar`），改善夸克 / UC / 手机自带浏览器上的辅助填充命中率。
- 新增 `looksLikeAutofillHost` 主机名校验（主机名 / IPv4 / `localhost` / IPv6 方括号），避免地址栏占位文字被误认为网站域名。

### 安全与隐私

- 无新增权限、无联网调用；辅助填充仍然只在浏览器或已绑定应用中聚焦密码框时显示本机小条，只读取当前窗口的输入框与地址栏用于匹配，不保存、不上传页面内容。
- 本版本未改变 `http://` 页面不触发系统自动填充 / 保存提示的浏览器限制，也未尝试绕过该限制读取页面内容。

### 验证

- 在 `android-native/` 使用 Gradle 8.11.1（JDK 17、Android SDK 35、`assembleRelease --offline`）构建并签名成功。
- `apksigner verify --print-certs`：签名校验通过，证书 SHA-256 与 0.4.0 一致（`b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`）；APK 10,041,163 字节，SHA-256 `F688116533F7C31367A1D0EB21D8206C43791D5DB32BD026A0BEB39B8C89D00C`。
- `aapt dump badging`：`package com.vaultbox.mobile`、`versionCode 7`、`versionName 0.5.1`、`minSdk 24`、`targetSdk 35`。
- MuMu 模拟器 Android 12：从已安装的 0.5.0（versionCode 6）覆盖安装 0.5.1（versionCode 7）成功；打开「设置 → 自动填充」确认新增的「网页登录没反应？先看这里」区块与更新后的辅助填充说明正常显示。
- 0.5.0 已完成的实测（MuMu Android 12）：登录自动保存 / 更新 / 撤销（原生 App）、WebView 网页表单的自动填充候选 / 登录保存 / 更新（`https://demo.example.com` 与 `http://localhost` 安全上下文）、设置页通知状态。本轮未在 Chrome 实机 / 实体手机上复测 http 页面（Chrome 对 http 页面不开放第三方自动填充属于其既有安全策略，本轮通过文档与设置说明明确告知，并提供了无障碍辅助填充方案）。

### 已知限制

- `http://`（非安全上下文）页面在 Chrome / Edge 等浏览器中不会触发系统自动填充与「保存到 VaultBox？」提示；仅能通过无障碍辅助填充手动填入已保存的用户名和密码，或在 VaultBox 中手动新增 / 更新账号。
- 无障碍辅助填充依赖各浏览器暴露的地址栏与输入框节点；若某个浏览器版本不暴露地址栏文本或密码框节点，可能仍无法显示填充小条。
- 尚未在实体手机上验证。

### 升级说明

- 0.5.0 / 0.4.x 用户直接覆盖安装 `VaultBox-Mobile.apk`（0.5.1，versionCode 7）即可，数据与设置不变。
- 测试建议：用 Chrome 访问一个 `https://` 网站登录（Chrome 需在设置 → 自动填充服务中选「使用其他服务自动填充」）验证系统自动填充与保存提示；用 `http://` 网站或夸克 / UC / 自带浏览器时，到「设置 → 自动填充 → 可选：辅助填充（无障碍）」开启辅助填充，聚焦密码框后点顶部小条里的账号填入。
- Windows 桌面版 `VaultBox.exe` 仍为 0.1.0（SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807`），本次无需重新下载。

---

## [0.5.0] - 2026-12-31（Android 原生版）

Android 原生版使用独立版本号；本版本把桌面版 0.1.0 的**登录成功后自动保存 / 更新账号**能力带到手机，并修复 Android 13+ 上改密 / 保存通知不显示的问题（合并了原 0.4.1 的默认设置对齐与桌面字段透传维护）。

### 新增

**登录成功后自动保存 / 更新账号（网页与 App，系统自动填充 `SaveInfo`）**

- 登录表单（单密码框 + 用户名/邮箱框）在**已解锁**、`loginSaveEnabled` 开启且对应网页 / App 自动填充开关开启时，附加系统 `SaveInfo`（`SAVE_DATA_TYPE_USERNAME | PASSWORD`，`FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE`）。登录成功后 Android 系统弹出「要将密码和用户名保存到 VaultBox 吗？」/「要在 VaultBox 中更新密码和用户名吗？」，点「保存 / 更新」后在后台合并（`onSaveRequest` → `VaultStore.tryAutoLoginSave` → `AutofillLogic.applyLoginSave`），规则与桌面版 `save_login` 一致：
  - 同网站（精确域名 / 子域名，或保存的网址与当前页面互为父子域名）或同 App（显式绑定 `autofillPackages`，或包名包含保存网址的品牌词）且**用户名相同（忽略大小写）**：更新密码，旧密码写入「密码历史」（最新在前、最多 20 条），记录撤销信息；若新密码与已保存密码相同，只更新最近使用 / 更新时间，不弹通知、不记历史。
  - **用户名不同或没有匹配账号**：新建条目并按域名 / 标题 / 用户名自动分类到内置分类（邮箱、金融、游戏、工作、开发、软件、社交、购物等规则，默认购物），带出该分类模板字段，`passwordHistory: []`、`desktopProcesses: []`；原生 App 新建的条目自动把包名写入 `autofillPackages`（下次打开同一 App 即可看到候选），网页条目的网址为 `https://<域名>/`。
  - 用户名留空时：优先选择密码相同的匹配条目，其次唯一的匹配条目；存在多个无法确定的匹配账号时返回 `ambiguous` 并提示不保存。
  - 没有任何已保存账号的网站 / App 也会在登录表单上提供保存提示（此前无匹配账号时直接不返回响应，无法保存新登录）。
- **新建账号可撤销**：`PendingUndo.prevItem` 改为可空（`null` 表示新建条目）；撤销时若新条目的密码未被再次修改则直接删除该条目（`applyUndoCreatedItem`），否则提示冲突。更新密码的撤销继续恢复改密前的完整条目（`applyUndoToData`）。
- 「设置 → 自动填充」新增 **「登录成功后自动保存 / 更新账号」** 开关（`settings.loginSaveEnabled`，默认 `true`）；设置值缓存在 `SharedPreferences`，锁定状态下的自动填充服务也能读取；新建保险库默认设置（`Defaults.kt`）补齐与桌面版 0.1.0 一致的 `loginSaveEnabled: true`、`desktopAutofillEnabled: true`、`desktopHotkey: "Ctrl+Alt+F"`，手机编辑账号 / 局域网同步继续原样透传桌面专用字段（`desktopProcesses` 等）。

**通知状态、权限引导与持久化提示**

- `AutofillNotifier` 新增精确通知状态 `notificationStatus()`：`ALLOWED`（已允许）/ `PERMISSION_DENIED`（Android 13+ 未授予 `POST_NOTIFICATIONS`）/ `DISABLED`（系统通知总开关关闭）/ `CHANNEL_DISABLED`（`vaultbox_autofill` 渠道被关闭）；发送前自动确保通知渠道存在，发送失败（权限 / 渠道 / 异常）返回 `false` 而不是静默吞掉。
- 解锁进入保险库后（Android 13+）**一次性**请求 `POST_NOTIFICATIONS` 权限（记录 `notifPermissionAsked`，拒绝后不再反复打扰）；设置页仍可手动重新请求。
- 「设置 → 自动填充」的 **「改密 / 登录保存通知」** 区块显示上述精确状态，并按状态提供按钮：**「请求通知权限」**、**「打开通知渠道设置」**（直达 VaultBox 的 `vaultbox_autofill` 渠道）、**「打开系统通知设置」**、**「刷新状态」**。
- 通知文案区分三种场景，均带 **「撤销」** 动作（`VaultUndoReceiver` → `VaultStore.undoAutoChange`）：改密更新「VaultBox 已更新密码」、登录更新「VaultBox 已更新账号」、登录新建「VaultBox 已保存新账号」（含分类名）；应用内顶部提示同步区分，标题改为「自动填充已保存 / 更新」。
- **通知不可用时的兜底**：如果通知未发出（未授权 / 通知被关闭 / 渠道被关闭 / 保险库已锁定等），VaultBox 把提示内容与 `changeId`（不含密码）暂存到本机 `SharedPreferences` 的 `pending_auto_notice`，下次解锁 / 打开保险库时在应用内顶部显示；若撤销记录仍在内存中，提示保留「撤销」按钮。

### 变更

- 版本号：`versionName 0.4.1` / `versionCode 5`（未单独发布，仅短暂替换过 Release 附件）→ **`0.5.0` / `versionCode 6`**；包名 `com.vaultbox.mobile`、`minSdk 24`、`targetSdk 35` 不变，沿用同一签名密钥（证书 SHA-256 `b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`）。`versionCode` 直接升到 6，确保装过 versionCode 5 维护包的设备也能正常覆盖升级。
- 锁定状态下不再对登录表单附加 `SaveInfo`（避免先提示保存、点保存后又报「已锁定未保存」的困惑）；改密表单保持原有行为。
- 文档：`README.md`、`docs/使用说明.md`、`docs/开发说明.md`、`CONTRIBUTING.md` 与 `CHANGELOG.md` 的 Android 当前版本同步为 `0.5.0`。

### 修复

- 修复 **Android 13+ 上改密 / 登录保存通知不显示** 的问题：此前只在设置页手动点「请求通知权限」，从未授权时系统通知被静默丢弃；现在解锁后自动请求一次权限、设置页显示精确状态（未授权 / 系统关闭 / 渠道关闭）与对应修复按钮，通知发不出去时提示会保留并在下次打开保险库时显示在应用内。
- 修复自动填充新建账号后无法撤销的问题（撤销记录支持 `prevItem = null` 的「新建」类型，撤销即删除该新账号）。
- 修复通知发送失败被静默忽略的问题（`post()` 返回布尔结果，失败即进入持久化提示兜底）。

### 安全与隐私

- 仍然**完全离线**：登录保存只在本机进程内处理系统 `SaveInfo` 回调，不上传任何数据、不新增网络权限；新增的运行时权限请求仅针对已声明的 `POST_NOTIFICATIONS`。
- 撤销记录只保存在进程内存（锁定 / 退出即清除）；持久化的待显示提示只保存提示文案、类型与 `changeId`，**不保存密码**。
- 登录自动保存仍受「已解锁 + `loginSaveEnabled` + 对应网页 / App 自动填充开关」三重门控；锁定状态不提示保存。
- 全部测试使用 MuMu 模拟器内的独立测试保险库与测试 App，未触碰真实保险库 / 真实手机数据。

### 验证

- 在 `android-native/` 使用 Gradle 8.11.1（JDK 17、Android SDK 35、`assembleRelease --offline`）构建并签名成功。
- `apksigner verify --print-certs`：签名校验通过，证书 SHA-256 与 0.4.0 一致（`b2afbc7255dadd3dcf97be2673bb0e3489d39236c49433379a22e4ae71dcffe5`）；APK 10,041,163 字节，SHA-256 `41550A4D5679FEA630EB02AFD64E9AFE248B261D5A2A2B95E4718FABC8E99224`。
- `aapt dump badging`：`package com.vaultbox.mobile`、`versionCode 6`、`versionName 0.5.0`、`minSdk 24`、`targetSdk 35`。
- **MuMu 模拟器 Android 12（SDK 32）实测**：
  1. 从模拟器上已安装的 0.4.0（versionCode 4）直接用 `adb install -r` 覆盖安装 0.5.0（versionCode 6）成功，数据与签名兼容；创建测试保险库并解锁。
  2. 「设置 → 自动填充」显示新增的「登录成功后自动保存 / 更新账号」开关与「改密 / 登录保存通知」区块，通知状态显示「已允许」（Android 12 安装即授予通知权限）。
  3. 测试 App（`com.example.vbxtestapp`，标准 Android 输入框）登录页聚焦用户名后，系统自动填充弹出 VaultBox 候选 `VBox Test App · alice@example.com` 等账号，点选即填入用户名和密码。
  4. 登录表单在没有任何已保存账号时输入 `alice@example.com` / `TestPass-123` 并提交 → 系统弹出「要将密码和用户名保存到 VaultBox 吗？」→ 点「保存」→ 自动新建条目（标题 `VBox Test App`、自动分类「网站/购物」、带出模板字段、绑定 `com.example.vbxtestapp`），发出通知「VaultBox 已保存新账号 / 已保存新账号「VBox Test App」到「网站/购物」」（渠道 `vaultbox_autofill`，带「撤销」动作），应用内顶部同步显示可撤销提示。
  5. 在应用内点「撤销」→ 提示「已撤销：已删除新建账号「VBox Test App」」，账号数回到 0。
  6. 再次登录保存创建账号后，用同一用户名 + 新密码 `Updated-789` 登录 → 系统弹出「要在 VaultBox 中更新密码和用户名吗？」→ 点「更新」→ 通知变为「VaultBox 已更新账号 / 已更新「VBox Test App」的登录密码，旧密码已存入密码历史」，账号总数保持不变（走的是更新而非新建）。
  7. 在应用内点「撤销」→ 提示「已撤销：「VBox Test App」的密码已恢复为旧密码」，系统通知被取消，账号编辑页密码强度回到旧密码对应的 79 bit（`Updated-789` 为 72 bit），账号数不变。
- **本轮未在模拟器上覆盖的路径**（如实记录）：Android 13+ 的 `POST_NOTIFICATIONS` 运行时权限弹窗与「未授权 / 系统关闭 / 渠道关闭」状态切换（MuMu Android 12 没有该运行时权限，代码路径已编译通过并做了静态检查）；通知栏「撤销」按钮的广播触发（与已验证的应用内「撤销」共用同一个 `undoAutoChange` 路径）；浏览器（Chrome）网页登录的 `SaveInfo` 流程（原生 App 的 `SaveInfo` 已验证，网页与 App 共用同一套 `onFillRequest` / `onSaveRequest` / `tryAutoLoginSave` 代码）；未在实体手机上验证（本机无实体 Android 手机）。

### 已知限制

- 手机端的登录自动保存依赖 **Android 系统保存提示**：必须由你在系统弹窗中点「保存 / 更新」才会写入；并非所有浏览器 / App 都会在登录后触发 `SaveInfo`（例如无页面跳转、表单未隐藏且未调用提交的页面可能不弹提示）。
- 系统保存提示无法像桌面扩展那样等待确认登录成功 / 失败后再保存：登录失败时也可能弹出提示，请点「不用了」；多步登录 / 验证码页面可能只在最终页面才触发保存。
- 网页登录新建条目时拿不到页面标题，标题使用域名（原生 App 使用应用名称）；用户名留空且存在多个匹配账号时不会保存（避免覆盖错误账号）。
- 撤销仅在本次运行 / 本次解锁期间有效；锁定后撤销记录清除，待显示的持久化提示会失去「撤销」按钮（旧密码仍可在「密码历史」查看）。
- 桌面版专属功能（全局快捷键、托盘 / 开机自启、QQ 自绘密码框、管理员权限程序提权）不适用于 Android；Android 的原生 App 自动填充由系统自动填充服务与可选无障碍辅助填充覆盖。
- 手机版尚未在实体手机上验证（仅在 MuMu 模拟器上实测），暂未提供 iOS 版。

### 升级说明

- Android 0.4.0 / 0.4.1（versionCode 4 / 5）用户：直接用新的 `VaultBox-Mobile.apk`（0.5.0，versionCode 6）覆盖安装即可，同一签名、数据格式与保险库文件兼容，无需迁移；已有保险库的 `loginSaveEnabled` 缺省按 `true` 处理（可在「设置 → 自动填充」关闭）。
- Android 13+ 用户：升级后首次解锁保险库时系统会询问通知权限，请选「允许」；若曾拒绝，可到「设置 → 自动填充 → 改密 / 登录保存通知」点「请求通知权限」或「打开系统通知设置」。
- Windows 桌面版 `VaultBox.exe` 仍为 0.1.0（SHA-256 `2741B63B605B1A4CA0B1AB5CACEB33E7030306CC7217DCFFF36610144654A807`），本次无需重新下载。

---

## [0.4.0] - 2026-12-29（Android 原生版）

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
