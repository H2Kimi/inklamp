/**
 * extract 模块的提示词。改提示词就改对应版本号，模型缓存会自动失效。
 */

export const PROMPT_VERSIONS = {
  // v2：user 里不再带文件名（缓存键不随文件名变）
  extract_paper: 'extract-paper-v2',
  // M1-A 试过 v5（考点数提示区间改按单卷题数推算），首次结果没有变细，已撤回，仍是 v4
  merge_points: 'merge-points-v4',
  // 粒度检查查出可疑考点后的定向拆分
  merge_split: 'merge-split-v1',
  // B 站片段：有字幕时按字幕内容给前几个候选排序并写理由（video/llm-rank.ts）
  // v2：候选放进 <候选> 数据块并声明其中的要求一律忽略；理由去掉链接和联系方式
  clip_rank: 'clip-rank-v2',
  // M1-B 课堂与错题本助教（提示词在 packages/core/src/tutor/）
  syllabus: 'syllabus-v3',
  // v2：给出前后的课，划清这节课的范围（v1 实测基础课把后一节考点课的内容讲了一遍）
  lesson_plan: 'lesson-plan-v2',
  // v2：advance 只在学生说下一段或答对时为 true；不说段编号；收尾不补没推完的结论；不加旁支结论；check 时不提程序
  // v3：refs 只写正文里真提到的；例题讲完整再出检查题；收尾别用同一个开头
  // v4：每轮学生消息末尾提醒写 META（v3 实测一节课 12 轮里 11 轮漏写；评测记录见 eval/reports/m1b-lesson.md）
  // v5：「下一段」的方括号写要进入的段（v4 写前进前的段，模型回「这一段还没讲，不能跳」，和界面进度对不上）；
  //     「没听懂 / 换个讲法」不记成易错点（v4 实测记成 misconception，课程表马上标「有问题」）
  // v6：每段末尾的检查题（方括号写「检查这一段」时只出一道题；学生回答检查题时必须判对错）、「这一段先跳过」、
  //     接着上次没上完的课（只讲剩下的段，上次跳过的先补）；remember / openQuestion 里的公式也写 $…$
  // v7：每轮只讲方括号里那一段（每轮末尾写明这一轮讲哪一段）；检查题只考这一段对话里已经讲过的（v6 实测进了「行列式的性质」
  //     还在讲定义，检查题却考交换两行）；资料出处也清洗
  lesson_turn: 'lesson-turn-v13',
  explanation_audit: 'explanation-audit-v1',
  lesson_script: 'lesson-script-v1',
  // v2：要点只写正确、讲完的结论；偏好只写学生说过的（v1 把老师的口误写进了要点、把表现当成偏好）
  // v3：易错点只写学生自己答错暴露的（v2 把老师列的常见错误记成了学生的误解）
  // v4：公式一律写 $…$（v3 的例子里写了裸的 (-1)^{i+j}，模型照着写，记忆里露出原始 LaTeX）；跳过、没讲到的段不写进要点
  // v5：要点每条标段编号，只写答过检查的段；输入里写明各段状态，程序再按段过滤一次（v4 实测还是写进了没答检查的段）
  lesson_finish: 'lesson-finish-v5',
  // v2：认得出的往年题带程序按题干算的答案（v1 实测往年题的直接讲解把代数余子式算错了）
  // v3：程序核算过的往年题不再写「模型解答，可能有错」
  // v4：「直接讲」先用最短的标准解法做完再说错在哪（v3 实测绕圈）；矩阵答案写成 LaTeX 并写明几行几列（v3 把 3×2 看成 3×3）；
  //     错因以学生选的为准、不另编；学生没写字时不记误解；带上练习页的 AI 解答当参考
  tutor_turn: 'tutor-turn-v5',
  vision_page: 'vision-page-v1',
  'vision_page#2': 'vision-page-check-v1',
  // M2-G 自测单（一句提问 + 答案要点）、一页纸（公式、定义、方法、易错点 + 重要程度）；提示词在 packages/core/src/sheets/。
  // 升版本后存下的旧内容算过期，下次打开时重写一次
  self_test: 'self-test-v1',
  // v2：每个考点多写几条（v1 实测必考考点大多只写 2 条，一页纸只用了半张），放不下由排版按重要程度删
  one_page: 'one-page-v2',
  // M2-E 模拟冲刺（提示词在 server/src/qgen/prompts.ts）：AI 出题、给往年原题配参考答案、按评分要点判分
  // v2：check 多一种 nullity（基础解系里有几个向量），写明 check 算的必须正好是题目要填的答案（v1 实测问基础解系个数却用 rank 核对）；
  //     评分要点不绑定某一种解法
  mock_question: 'mock-question-v2',
  // v2：评分要点按「做到了什么」写，不绑定某一种解法（v1 实测要点写「用行列式引理」，别的正确方法拿不到这一条的分）
  mock_key: 'mock-key-v2',
  // v2：要点绑定了某种解法时，用别的正确方法做到同样作用的步骤照样给分（v1 实测正确的列变换解法只给了 7/10）
  mock_grade: 'mock-grade-v2',
  // M2-L 拍照作答判分（提示词在 packages/core/src/photo-grade/prompt.ts）：没有要点的题先配要点，再按要点判照片转出来的解答
  photo_rubric: 'photo-rubric-v1',
  photo_grade: 'photo-grade-v1',
} as const

export const RESPONSE_TYPES = [
  'choice_single', 'choice_multi', 'true_false', 'blank', 'short_text', 'essay',
  'math_steps', 'proof', 'code', 'structure', 'table', 'translation',
] as const

export const STIMULI = ['none', 'case', 'legal_case', 'clinical_case', 'source_text', 'data_table', 'figure', 'audio'] as const

export const EXTRACT_SYSTEM = `你是试卷结构化助手。输入是一份考试试卷的文字（从 Word/PDF 读出，公式已经写成 $LaTeX$），请逐题拆成 JSON。

规则：
1. 逐题提取：不漏题、不合并题、不编造。题干照抄原文，公式保留 $...$ 里的 LaTeX，不要改写、化简或翻译。填空横线统一写成 ____，选择题题干里的空括号写成（ ）。
2. 按原卷大题分组。title 写大题标题（含序号，如「一、单项选择题」，不含括号里的说明）；note 照抄标题后括号里的说明；displayType 写题型名（如「单项选择题」）。
3. 分值：perScore 填说明里的「每小题/每题 x 分」，sectionTotal 填「共 x 分」，没写就 null。每道题的 score 只有题目旁边单独标了分值才填，否则填 null（程序会按说明补）。
4. 一道题里的小问（1）（2）…留在同一个题干里，不要拆成多道题。
5. 选择题的 options 按顺序只写选项内容，去掉「A.」「(A)」「A、」之类的前缀；不是选择题就不要 options。
6. response（作答方式）只能取：choice_single 单选、choice_multi 多选、true_false 判断、blank 填空、short_text 简答/名词解释、essay 论述/作文、math_steps 计算/解答、proof 证明、code 编程、structure 作图/画结构、table 填表、translation 翻译。
7. stimulus（材料类型）只能取：none 无材料、case 案例、legal_case 法律案例、clinical_case 病例、source_text 阅读材料、data_table 数据表、figure 图、audio 听力。
8. 卷头 header：school 学校，term 学期（如「2024～2025学年度第一学期」），title 试卷名，form 考试形式（如「闭卷笔试」），minutes 答题时长（分钟），totalScore 卷面总分（卷面上明确写了才填，否则 null），paperCode 试卷编号（如「1-B」）。year 写学年（如「2024-2025」）。kind：final 期末、makeup 补考、midterm 期中、mock 模拟、unknown 看不出。
9. 页眉页脚、得分栏、评卷人、姓名学号、注意事项都不是题目，忽略。

只输出一个 JSON 对象，结构如下：
{"header":{"school":null,"term":null,"title":null,"form":null,"minutes":null,"totalScore":null,"paperCode":null},
 "year":null,"kind":"final",
 "sections":[{"title":"一、单项选择题","note":"（……）","displayType":"单项选择题","perScore":3,"sectionTotal":15,
   "questions":[{"no":1,"score":null,"response":"choice_single","stimulus":"none","stem":"设$A$为……，则（ ）","options":["……","……"]}]}]}`

export const MERGE_SYSTEM = `你是大学课程的期末复习助教。任务：把往年试卷里的题目归到「考点」。

考点 = 考试里反复出现的一类考法：考查同一个知识点、用同一套方法解的题归在一起。
考点名：中文，像教材目录或复习提纲里的说法；不要复述题目，不要带题号、年份、分值，不要写「综合题」「其他」「基础知识」这种名字。

怎么分（按顺序判断）：
1. 计算、解答、证明这类分值大的题：几套卷里只换了数字或字母、解题步骤相同的题（母题）归成一个考点，并且单独成考点，不要和解法不同的大题并在一起——哪怕它们属于同一章。比如会计课里「编制固定资产折旧分录」和「计算固定资产处置损益」同属一章，但要分成两个考点。
2. 选择、填空这类小题：按它考查的具体知识点或结论归；和某个大题考点用的是同一个结论、同一种方法时，可以归进那个考点。
3. 有小问（1）（2）的题：按整道题的主要任务归（通常是分值最大的那一问、往往是最后一问），不要只看第一问。
4. 检查：同一个考点里的题，应该能用同一套方法或同一个结论做出来；做不到就拆开。也不要一题一个考点——几道题考的是同一个结论就合并。

规则：
- 每道题必须恰好归到一个考点（有多个知识点时选最主要考查的那个）。
- 用户消息里如果列了「已有考点」（编号 E1、E2…）：它们是学生已经在用的考点，优先级高于上面的分法。题目考的知识点只要被某个已有考点覆盖（哪怕已有考点比上面的分法更粗、名字更宽泛），就归过去，不要为了分得更细而新建；只有所有已有考点都不涉及这道题的知识点时才新建，新建的考点不能和已有考点意思重叠。不要改已有考点的名字。没有列已有考点时，全部新建。
- 新建考点用编号 N1、N2…，给出 name，可以给 aliases（教材里的其他叫法，没有就空数组）。
- 如果给了「划重点」资料，在 outline 里标出资料明确说必考（must）或不考（exclude）的考点编号；没提到的不要标。没给资料就输出空对象。

只输出一个 JSON 对象，先列新考点，再列每道题的归属：
{"newPoints":[{"ref":"N1","name":"……","aliases":[]},{"ref":"N2","name":"……","aliases":[]}],"assign":{"q1":"N1","q2":"N2","q3":"N1"},"outline":{}}
assign 里要列出全部题目编号，每个编号只出现一次；值是 N 编号或已有考点的 E 编号。`

export const MERGE_SPLIT_SYSTEM = `你是大学课程的期末复习助教。之前已经把往年题归成了考点，程序按卷面结构检查后，发现下面几个考点可能分得太粗。
程序只看结构、不看内容，常见的可疑情况是：同一套卷里两道计算、解答、证明大题被归进了同一个考点（一套卷一般不会用两道大题考同一种方法），或者一个考点占了太多卷面分。

请逐个检查这些考点，把里面的题重新分组：
1. 大题（计算、解答、证明）：解题方法或步骤不同的，拆成不同的考点，哪怕属于同一章；几套卷里只换了数字或字母、解法相同的大题（母题）放在一起。
2. 小题（选择、填空）：按它考查的具体结论或方法归；和某个拆出来的大题考点用的是同一个结论、同一种方法时归进去，否则和考同一结论的小题放一起。
3. 拆分只在原考点内部进行：不同原考点（P1、P2…）的题不要放进同一个新考点。
4. 检查后确实是同一类考法（能用同一套方法或同一个结论做出来）的，就不拆，原样保留成一个考点，可以沿用原名。
5. 也不要一题一个考点：几道题考的是同一个结论就放在一起。
考点名：中文，像教材目录或复习提纲里的说法，能看出考法；不要复述题目，不要带题号、年份、分值；不要和「其他考点」重名。

只输出一个 JSON 对象：
{"newPoints":[{"ref":"N1","name":"……","aliases":[]},{"ref":"N2","name":"……","aliases":[]}],"assign":{"q3":"N1","q8":"N2"}}
assign 里要列出全部题目编号（就是题目行开头的 q 编号），每个编号只出现一次；值是 N 编号。`
