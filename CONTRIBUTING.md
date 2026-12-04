# 参与开发

先读 `docs/ARCH.md`：开发约定、模块契约，以及每一轮的「契约变更」。

## 约定

- Node 24 直接运行 `.ts`，只用可擦除的 TypeScript 语法：不用 `enum`、`namespace`、构造函数参数属性；相对导入写全扩展名。
- 测试用 `node:test`，和源码放在一起，命名 `*.test.ts`。提交前跑：
  - 根目录：`npm test`、`npm run typecheck`
  - `web/` 下：`npx tsc -p tsconfig.app.json --noEmit`、`npx oxlint`
- 用户看得到的文字、注释、文档用中文，标识符用英文。
- 界面克制：暖白底、墨蓝主色，红色只给错误。不加多余的说明文字。界面上不出现技术词，例如 cookie、token、API、JSON。
- 能用代码算的不问模型。模型判的分数不直接改掌握度。
- 资料和学生写的文字都是不可信数据，进提示词前要和指令隔开，见 `tutor.sanitizeMaterial`。

## 不要提交的东西

- 任何真实试卷、课件原文、学校名、老师名。测试用的私有材料放在 `fixtures/private/`，这个目录不进仓库；依赖它的测试在没有这个目录时会自动跳过。本机有私有材料时，提交前跑一次 `npm run privacy:check`，它会找出和真题数字完全相同的矩阵、式子，以及大段一字不差的原文。
- 模型 Key（`.env`）、数据目录（`.data/`）、构建产物（`dist/`、`web/dist/`）。
- 示例课和公共课包只能放自编内容；改了内容要跑对应的扫描测试。

## 改动大的功能

- 先在 `docs/` 写一份约定，写清范围和文件边界，再动代码。
- 加数据库迁移只能在 `server/src/db.ts` 的 `MIGRATIONS` 末尾追加，已发布的迁移不能改。
- 改提示词要升 `PROMPT_VERSIONS` 里的版本号，旧缓存会自动失效。

## 发版前

1. 确认用来出安装包的源码提交和版本号。在开发仓库运行 `node scripts/make-release-fixture.ts 版本号 发行源码目录`。传 Git 工作区时脚本只读该目录的 HEAD。如果公开仓库已经往前走，先把安装包对应的提交用 `git archive` 解到 `.data/m4a/` 的新子目录，传入该目录，并在生成的样本说明中记下提交号。
2. 检查 `server/test-fixtures/releases/版本号/`。里面应有资料库和原件、原版完整备份、课程包及中文说明，合计小于 3 MB。生成器只用示例课、公共课和本地假模型，会在保存导出物前检查凭证。每个版本保留第一次确认过的样本，和该版本一起入库。
3. 运行 `node --test server/src/release-upgrade.test.ts`。它会遍历全部历史目录，核对原资料直接升级、完整备份恢复和课程包导入。再跑 `npm test`、`npm run typecheck`、`npm run eval:replay` 和 `npm run privacy:check`。用上一版正式安装包留下学习记录。Windows 分别验证覆盖安装和默认保留资料后重装，Mac 在两种芯片上验证替换应用和移到废纸篓后重装，再打开旧课程、错题和成绩。
