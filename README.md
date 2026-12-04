# Inklamp 灯下

> 悟已往之不谏，知来者之可追。
>
> ——陶渊明《归去来兮辞》

为大学生期末考试/期初重考急救而生的AI辅助智能复习台。把往年卷、课件和笔记，讲成一节一节的课。

[下载](https://github.com/H2Kimi/inklamp/releases/latest) · [介绍页和宣传片](https://h2kimi.github.io/inklamp/) · [Windows 安装说明](docs/INSTALL-WINDOWS.md) · [macOS 安装说明](docs/INSTALL-MACOS.md)

![首页：明天考的课换成考前三件事，其他课照常排](docs/images/home.png)

## 能做什么

通过AI智能体辅助制定最高效的复习计划，对症下药快速抢分。

**先算出考什么。** 把往年卷、老师划的重点、课件、习题、笔记拖进来，自动找出考点，按考过几次、老师强调多少分成必考、重点、了解。没有往年卷也能用，会按资料估计，并说明这是估计。

**再排好先学什么。** 按考试日期和考点之间的前后依赖排复习路线，0 基础先补基础课。时间不够时写清先放哪些、大约少几分。几门课一起考时，计划页会说清今天怎么分时间。

![复习路线：今晚、明天、往后几天各学哪几节](docs/images/route.png)

**一节一节讲到你会。** 按课程表上课，老师记得你之前学过什么、哪里错过、问过什么。每一段讲完先过一道检查题，答错先拆成小步，过关才往下。课的开头会亮出一道你上传的往年原题，学完这节课再回来做它。

![课堂：示例课的录制回放](docs/images/lesson.png)

**练到考场上不慌。**

- 往年原题：先看答案和思路再自己判；
- 同类题：数字随机变，答案由程序核对。目前有 116 类，覆盖线性代数、概率论、高等数学（上下）、大学物理（上，带单位核对），以及计算机网络、数字逻辑、操作系统、数据结构、数据库、会计里能算出标准答案的题；
- 错题本：助教陪你想，也可以直接讲；
- 限时模拟卷：全屏考场、交卷判分、逐题复盘；
- 自测单、能打印的一页纸。

**考前 24 小时。** 首页把明天要考的课换成三件事：复测顽固错题、自测单（开卷的课换成一页纸）、必考题的「第一步」快看。这门课的新课先收起来，考完再说。

![必考题「第一步」快看](docs/images/first-steps.png)

**考完以后。** 记一下考了什么，看押中了多少；没过的话一键转成补考复习。

**公共课直接开始。** 高等数学（上、下）、线性代数、概率论与数理统计、大学物理（上）、中国近现代史纲要自带课程包，导入就能上课、练习、模拟。

**其他：**

- 照片、扫描件能识别，大题可以拍照交上来判分；
- 离线练习包：导出一个文件发到手机上，断网也能做题，做完把成绩带回电脑；
- 换电脑时，设置页能把全部学习记录备份成一个文件，在新电脑上恢复；
- B 站视频片段能对到每一段课；
- 课程包可以发给同学，同学导入就能直接上课，不用再花钱分析。

## 下载和安装

在 [Releases](https://github.com/H2Kimi/inklamp/releases/latest) 下载：

| 系统 | 文件 | 说明 |
|---|---|---|
| Windows 10/11 | `Inklamp-<版本>-win-x64-setup.exe` | 双击安装，不需要管理员权限 |
| macOS（Apple 芯片） | `Inklamp-<版本>-mac-arm64.zip` | 解压后把 Inklamp 拖进「应用程序」 |
| macOS（Intel） | `Inklamp-<版本>-mac-x64.zip` | 同上 |

第一次打开时如果看到系统提醒，请按对应的安装说明操作。[Windows 安装说明](docs/INSTALL-WINDOWS.md) · [macOS 安装说明](docs/INSTALL-MACOS.md)

打开后先在首页「接上一个模型」：粘贴 Key 就行，能自动认出是哪家，支持 DeepSeek、通义千问、Kimi、智谱、豆包、硅基流动、OpenAI、Claude、Gemini、OpenRouter 和中转站。不想马上填 Key，也可以先点「看看示例课」。

**花费**：读三套卷子大约几分钱，上一节课两三分钱，都算在你自己的 Key 上。设置页能看到花了多少，也能设上限。

## 代码签名

请先看下载页标明的签名状态。Windows 已签名版本可右键打开安装包的「属性 → 数字签名」，查看签名者 SignPath Foundation。[代码签名政策 / Code signing policy](CODE_SIGNING_POLICY.md)

以下署名在申请通过后生效。

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## 从源码运行

需要 Node.js 24。

```bash
npm ci
cd web && npm ci && npm run build && cd ..
npm start            # 启动后终端会打印一次性登录链接
```

开发：

```bash
npm run dev:server   # 后端
cd web && npm run dev
```

测试和检查：

```bash
npm test             # 后端、core、打包脚本、评测、前端纯函数的测试
npm run eval:replay  # 公开评测集的离线回放（不花钱，CI 里也跑）
npm run e2e          # 真实后端 + 浏览器 + 本地假模型走一遍学生主流程（需要 playwright-core 和 Chromium，可用 E2E_PLAYWRIGHT_DIR、E2E_CHROMIUM 指定）
npm run typecheck
cd web && npx tsc -p tsconfig.app.json --noEmit && npx oxlint
```

打包：

```bash
npm run build:app:win    # Windows 安装包
npm run build:app:mac    # macOS
npm run build:win        # 便携版（解压即用）
npm run build:mac
```

## 代码在哪

- `packages/core/`：资料解析、考点分析、掌握度和排程、程序核对的母题内核（数学、物理、计算机与会计步骤题）、课堂提示词
- `server/`：本地后端（Hono + node:sqlite），只监听本机；接口说明在 [server/README.md](server/README.md)
- `web/`：界面（React + shadcn/ui）
- `eval/`：公开评测集、录制的模型回答、模拟学生和回放
- `e2e/`：端到端检查
- `packaging/`、`scripts/`：便携版、桌面 App 和构建脚本
- `docs/`：开发约定和模块契约（[ARCH.md](docs/ARCH.md)）、动效规范、安装说明

参与开发前请先看 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可

[MIT](LICENSE)。随附的示例课和公共课课程包是本项目自编的，随项目许可发布。
