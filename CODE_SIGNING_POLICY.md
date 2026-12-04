# 代码签名政策 / Code signing policy

Inklamp 正在准备申请 SignPath Foundation。请以对应版本下载页的「已签名」或「未签名」说明为准。已签名版本可在 Windows 的「属性 → 数字签名」中查看签名者 SignPath Foundation。[官方下载页](https://github.com/H2Kimi/inklamp/releases)

Inklamp is preparing its application to SignPath Foundation. Each release states whether its Windows download is signed. For a signed release, open the file’s Properties and check the Digital Signatures tab for SignPath Foundation. [Official releases](https://github.com/H2Kimi/inklamp/releases)

**申请通过后生效 / Effective upon acceptance**

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## 签署范围 / What we sign

GitHub 托管的运行机从公开仓库的发行提交构建 Windows x64 桌面版。第一份签名申请包含采用 Inklamp 图标和版本信息的 Electron 主程序 `Inklamp.exe` 和 NSIS 生成的 `卸载.exe`。第二份申请是装入这两份签名原件后的 `Inklamp-<版本>-win-x64-setup.exe`。随附的第三方库按上游原样分发。Mac 压缩包中的应用使用临时签名，尚无 Apple 开发者签名和公证。[发版工作流](.github/workflows/release.yml) · [签署文件清单](.signpath/)

GitHub-hosted runners build the Windows x64 desktop release from the tagged source in the public repository. The first request covers the Electron executable branded for Inklamp and the NSIS uninstaller, named `Inklamp.exe` and `卸载.exe`. The second covers the installer that embeds those signed files. Bundled third-party libraries retain their upstream binaries. Mac apps use ad hoc signatures and have no Apple Developer ID signature or notarization. [Release workflow](.github/workflows/release.yml) · [Artifact configurations](.signpath/)

## 提交、审核与批准 / Roles and approval

| 职责 / Role | 成员及权限 / Member and responsibility |
| --- | --- |
| 源码提交者和审核者 / Committer and reviewer | 维护者 H2Kimi 审核外部贡献、构建脚本及工作流，决定哪些改动进入发行分支。H2Kimi reviews external contributions, build scripts and workflows before accepting changes for release. |
| 签名请求提交者 / Signing submitter | 发布工作流使用专用 CI 身份提交本次运行生成的产物。该身份只有提交权。The release workflow submits the artifacts from its own run using a submit-only CI identity. |
| 正式签名批准者 / Release signing approver | 仅 H2Kimi。每份请求都须核对仓库、标签、提交、构建记录和文件清单，并在 SignPath 中人工批准。Only H2Kimi can approve. Each request requires a manual review of its repository, tag, commit, build run and file list in SignPath. |

全体项目成员访问 GitHub 和 SignPath 均须启用两步验证。签名完成后，维护者还须复核草稿并手动发布。[维护者 H2Kimi](https://github.com/H2Kimi)

All team members must use multi-factor authentication for both GitHub and SignPath. The maintainer reviews and publishes the draft release after signing. [Maintainer H2Kimi](https://github.com/H2Kimi)

## 隐私 / Privacy

课程、进度和设置保存在学生的电脑上。Inklamp 项目不收集个人资料或使用统计。以下联网功能会向对应服务发送完成该功能所需的信息。

Courses, progress and settings are stored on the student’s computer. The Inklamp project collects no personal data or usage analytics. The following features contact external services.

- **模型服务 / Model providers**　学生自行配置服务商后，分析与授课会向所选服务发送相关资料、提问或作答。服务商按其隐私政策处理这些内容。After the student configures a provider, model features send relevant study material, questions or answers to that provider under its own privacy policy.
- **检查更新 / Update checks**　开启更新检查时，程序访问 GitHub 查询公开版本，设置中可以关闭。When update checks are enabled, the app requests public release information from GitHub. Students can turn this off in Settings. [GitHub 隐私声明 / Privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
- **B 站片段 / Bilibili clips**　课堂可在登录前用课程名、课题和分段标题搜索公开视频。学生选择扫码登录时会连接 B 站，登录后可用该账号获取字幕定位片段。Lessons may search public videos using course and topic titles before sign-in. Choosing QR sign-in contacts Bilibili. Once signed in, subtitle lookup can use that session to locate a clip. [哔哩哔哩隐私政策 / Privacy policy](https://www.bilibili.com/blackboard/privacy-pc.html)
