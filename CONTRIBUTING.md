# Contributing to VaultBox

欢迎，感谢你对 VaultBox 有兴趣并愿意参与贡献！

参与方式不限于写代码：反馈问题、改进文档、补充翻译、报告使用体验或帮忙验证不同软件 / 设备上的自动填充兼容性，都很有价值。本文档给出参与方式与项目约定。

## Asking Questions

有使用问题？请先阅读 [docs/使用说明.md](docs/使用说明.md) 中的使用教程与 FAQ，然后通过 GitHub Issues 的 **User Support** 模板提问。提交前请先搜索是否已有相同问题或讨论。

## Providing Feedback

欢迎通过 GitHub Issues 提供反馈：

- 使用问题 → **User Support**
- 软件缺陷 → **Bug Report**
- 新功能建议 → **Feature Request**

请保持友善、具体，并尽量附上复现步骤、截图与系统信息（不要提交真实的保险库密码或任何个人账号凭据）。

## Reporting Issues

### Look For an Existing Issue

在新建 Issue 之前，请先搜索 [open issues](https://github.com/Mrwan007/VaultBox/issues)，确认问题尚未被报告。

如果已有相同问题，欢迎在对应 Issue 下补充你的环境与复现信息，或使用 reaction 代替 “+1”：

* 👍 - upvote
* 👎 - downvote

### Bug Report

提交 Bug 前请确认：

1. 正在使用最新版本（[GitHub Releases](https://github.com/Mrwan007/VaultBox/releases) 或最新 `main` 构建）。
2. 已经升级到最新的 `VaultBox.exe` / `VaultBox-Mobile.apk`，并只运行一个 VaultBox 实例。
3. 对于浏览器自动填充问题，已在「设置 → 自动填充」重新点「注册桥接并导出扩展」并刷新扩展。
4. 对于桌面软件自动填充问题，已确认目标程序绑定正确；管理员权限程序（如雷神加速器）已通过「以管理员身份重新启动 VaultBox」；纯游戏 / 完全自绘且无聚焦输入框的界面属于已知限制（见使用说明）。
5. 这是可以复现的缺陷，而不是使用问题；请提供详细步骤、截图与（如适用）错误文案 / 日志。

### Creating Pull Requests

欢迎提交 Pull Request！提交前请阅读下方 [Pull Requests](#pull-requests) 与 [Release Process](#release-process)。

- 请从最新 `main` 创建分支，每个 PR 聚焦一个明确的改动。
- 遵循现有代码风格（TypeScript/React + Rust + Node 后端 + Kotlin Android；界面文案为中文）。
- 涉及用户可见行为的改动请同步更新 `CHANGELOG.md`（文件最顶部对应版本小节）与 `docs/使用说明.md`；开发/构建相关文档在 `docs/开发说明.md`。
- 运行相关检查（见下文），并在 PR 描述中说明测试方式。
- 建议在 PR 中说明是否使用 AI 工具辅助，并对提交内容负责。

### Commit Messages

请使用清晰、带范围的详细提交信息（推荐 [Conventional Commits](https://www.conventionalcommits.org/) 风格），避免所有文件共用一条笼统的初始提交说明：

- `feat(desktop): support custom global hotkey for desktop autofill`
- `fix(autofill): keep login auto-save pending across OTP pages`
- `fix(elevated): wait for old WebView2 children before relaunching`
- `docs: add MIT license and GitHub release guide`
- `chore(github): add issue forms, PR template and CI workflow`

提交正文请说明「改了什么、为什么改、如何验证」，涉及用户可见行为时在正文中关联 `CHANGELOG.md` / `docs/使用说明.md` 的更新。

## Pull Requests

提交 PR 时请：

1. 填写 [Pull Request 模板](.github/PULL_REQUEST_TEMPLATE.md)（变更摘要、类型、测试方式、检查清单）。
2. 保证以下检查在本地通过（按改动范围执行）：

```bash
npm run build       # TypeScript 类型检查 + 前端构建
npm test            # Node 后端自测（10 项）
npm run test:rust   # Rust 后端测试（40 项；需在 ASCII 路径的镜像目录运行，见 docs/开发说明.md）
```

3. 遵守 VaultBox 的**本地优先 / 严格离线**原则：**禁止**加入互联网云同步、遥测、崩溃上报、在线更新 / 在线泄露检测、账号体系、NAS / SMB / 映射盘备份等；唯一允许的网络功能是同一 Wi-Fi 下由用户手动开启的手机直连同步（`server/lansync.mjs`、`src-tauri/src/lansync.rs`、`src/android/`），且保持仅局域网可用（无中继、无账号、不联网）。
4. 不要提交真实保险库文件、主密码、备份文件、`*.keystore` / `*.jks`（Android 签名密钥）、`AGENTS.md`（内部开发记录）或预编译二进制（`VaultBox.exe`、`VaultBox-Mobile.apk`）；它们已被 `.gitignore` 排除。
5. 提交即表示你同意你的贡献以 [MIT License](LICENSE) 授权。

## Release Process

VaultBox 使用语义化版本号（`主版本.次版本.修订号`），桌面版当前为 `0.1.0`，Android 原生版为 `0.5.0`（使用独立版本号）。**每个版本都必须完成以下事项**：

1. 在 `CHANGELOG.md` 最顶部新增 `## [x.y.z] - YYYY-MM-DD` 小节，写明「新增 / 变更 / 修复 / 安全 / 验证 / 已知限制 / 升级说明」，并记录真实测试结果。
2. 同步更新 `docs/使用说明.md`（文首适用版本/日期与受影响章节）、`README.md` 及版本号字段：
   - 桌面版：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`
   - Android：`android-native/app/build.gradle.kts` 的 `versionName` / `versionCode`
3. 构建并验证：`npm run build`、`npm test`、`npm run test:rust`，以及对应的桌面 / 浏览器 / 手机端测试。
4. 打包 `VaultBox.exe`（`打包 VaultBox.exe.cmd`）与 `VaultBox-Mobile.apk`（`android-native/`，使用自己的签名密钥，切勿把 `.keystore` 提交到仓库）。
5. 打标签 `vX.Y.Z` 并推送 `main` 与标签，在 GitHub Releases 创建对应版本并上传 `VaultBox.exe` 与 `VaultBox-Mobile.apk` 附件（标题使用 `vX.Y.Z`，正文参考 CHANGELOG 要点与下载说明）。
6. 不要删除或修改仓库根目录下的 `LICENSE` 版权声明。

## Thank You

无论贡献大小，每一份开源贡献都让 VaultBox 变得更好，感谢你抽出时间参与！
