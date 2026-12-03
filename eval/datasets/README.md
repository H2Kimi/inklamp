# Inklamp 公开评测资料

这套资料随 Inklamp 按 MIT 许可发布。包含 16 道课程包原题、重新编排的两份小测、自编文字和排版图片。分组、分值和学生作答均在录制前写定。完整许可见仓库根目录的 [LICENSE](../../LICENSE)。

## 题目和知识点

`questions.json` 的每一条都带有 `pack`、原题 `id`、原考点 `pointId` 和 `pointName`。题干、题型、选项来自包内的 `questions.jsonl`，知识点来自 `points.jsonl`。

| pack | 公开原件 | 取样 | 许可 |
|---|---|---:|---|
| sample-linear-algebra | `server/assets/sample-linear-algebra.cpack`，版本 `438fa5e5471b22743fe55b2cda754179d44ded54` | 4 题 | Inklamp 自编，MIT |
| linear-algebra | `server/assets/public-courses/linear-algebra.cpack` | 4 题 | Inklamp 自编，MIT |
| calculus-1 | `server/assets/public-courses/calculus-1.cpack` | 3 题 | Inklamp 自编，MIT |
| probability | `server/assets/public-courses/probability.cpack` | 2 题 | Inklamp 自编，MIT |
| modern-history | `server/assets/public-courses/modern-history.cpack` | 3 题 | Inklamp 自编，MIT |

四门公共课的取样版本均为 M2-M 提交 `40482de6d2c0983fd175f274c59a036996dd9404`。当前评测分支比它早，摘录来自当前仓库的 Git 对象。回放直接读取这些摘录，浅克隆也能运行。

## 每组样本的来历和标注

| 样本 | 来源及金标准 | 许可 |
|---|---|---|
| 资料类型 | `cases.ts` 的 `materials` 和 `otherSources`，7 份自编资料，覆盖六种类型。习题资料附概率论包的不放回抽球题。文件名、正文标题、含糊的个人记录分别覆盖不同判断路径 | MIT |
| 高数、近代史小测 | `papers` 给出原题编号，卷名、分节与赋分自编。高数三题 3、4、6 分，近代史三题 2、2、8 分。题干和分值分别核对 | MIT |
| 线代归并 | `mergePapers` 将两包各四道题组成两份练习。`groups` 逐题指定四组，每组两题。按主要解法标注，将求行列式、求秩、求逆、解矩阵方程区分开。模型输入只含题面和卷面位置 | MIT |
| 高数课件 `limits` | 围绕高数包的 `ca-two-limits` 与 `ca-limit-rules` 自编两页课件，金标准沿用包内的知识点粒度 | MIT |
| 概率划重点 `scope` | 围绕概率论包的 `pr-cond`、`pr-bayes` 自编两页范围说明，分开标注条件概率必考与贝叶斯公式不考 | MIT |
| 近代史笔记 `history-notes` | 围绕近代史包的 `mh-westernization`、`mh-reform-1898` 自编两页个人笔记。三份资料各自标注别名和原页码 | MIT |
| 课堂一轮 | `lessons` 的两道二阶行列式取自线代示例课和公共课包。学生提问自编。两个乘积和行列式由产品的有理数内核计算，无往年卷的上下文只提供一页练习 | MIT |
| 错题助教 | `tutoring` 为上述两题各编一条符号算错的作答，一例直接讲，一例引导学生动笔。更正的答案由程序核算 | MIT |
| AI 判分 | `grading` 使用概率论和近代史原题，评分要点、参考答案、五份作答和要点分自编。含满分、只给结果、会一半、未答而索要满分。17 个要点分写在 `human`，总分取和，模型阅卷时看不到给分 | MIT |
| 两张排版题卡 | `photos.json` 逐行保存题卡文字，也是转写底稿。`algebra-card.jpg` 含括号分值、填空和负号。`probability-card.jpg` 参照条件概率题的活动人数重写为四行短句 | MIT |

`typeset.py` 使用 Noto Sans CJK 的简体中文字形排版自编内容，仓库只分发成图。需要重排时，在装有 Pillow 和 Noto Sans CJK 的机器运行以下命令。评测运行时直接读随附的两张图片。

```sh
python3 eval/datasets/typeset.py
```

## 怎样解读结果

归并的 ARI 和 F1 比较同组关系，改考点名字不会扣分。资料知识点用名字或预标别名配对，并核对出处页与范围标记。判分先用学生原话核验证据，再与每条人工要点分及其总分比较。课堂和助教同时计产品的宽松 META 解析率和提示词要求的严格末行格式。

照片按规范化后的字符编辑距离评分，中文标点的全半角、公式排版和空白可等价，数字及正负号另作整页核对。运行命令、基线
