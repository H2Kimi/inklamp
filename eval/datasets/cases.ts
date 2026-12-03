// 来源、许可和标注尺度见同目录 README.md。各题编号直接沿用课程包。
import type { SourceRole } from '@exam/core'

export const papers = [
  { id: 'calculus', title: '高等数学（上）自编小测', total: 13, items: [
    { id: '9d3799c46b55e00a', score: 3, section: '一、单项选择题' },
    { id: '6981b4baba85f4d8', score: 4, section: '二、填空题' },
    { id: '47ef8e97156978d1', score: 6, section: '三、计算题' },
  ] },
  { id: 'history', title: '中国近现代史纲要自编小测', total: 12, items: [
    { id: '8c77645a006a0e12', score: 2, section: '一、单项选择题' },
    { id: 'ea9f56836874557b', score: 2, section: '一、单项选择题' },
    { id: 'ffa2a856e612321e', score: 8, section: '二、简答题' },
  ] },
]

// 按解题所需的方法独立标注。卷内顺序与组标号无关；归并时只发题面。
export const mergePapers = [
  ['820b852d08b7c5a5', 'd91ca95c454e5891', 'c05f64ab830b2286', 'a0f0fd673cffb2d0'],
  ['5acec412abcfb082', '1abbd967accccd4b', '3cf94d3b74037559', 'a25833155b2aee60'],
]
export const groups = [
  { method: '二阶行列式求值', ids: ['820b852d08b7c5a5', '3cf94d3b74037559'] },
  { method: '行化简求秩', ids: ['c05f64ab830b2286', '5acec412abcfb082'] },
  { method: '求给定矩阵的逆', ids: ['a0f0fd673cffb2d0', '1abbd967accccd4b'] },
  { method: '整理并求解矩阵方程', ids: ['d91ca95c454e5891', 'a25833155b2aee60'] },
]

export interface Material {
  id: string
  fileName: string
  role: 'slides' | 'outline' | 'notes'
  pages: string[]
  gold: { names: string[]; page: number; signal?: 'must' | 'exclude' }[]
}

export const materials: Material[] = [
  { id: 'limits', fileName: '第五讲课件.txt', role: 'slides', pages: [
    '两个重要极限\n第一个重要极限讨论 sin x / x 在 x 趋于零时的值，角度要用弧度。第二个重要极限把指数式化到 e 的标准形式。',
    '极限的四则运算\n求和、差、积的极限可分别求极限再运算。对商还要检查分母的极限不为零。',
  ], gold: [{ names: ['重要极限'], page: 1 }, { names: ['四则运算', '极限运算律'], page: 2 }] },
  { id: 'scope', fileName: '回看清单.txt', role: 'outline', pages: [
    '这次考核请按下面两条准备。\n条件概率必考，要能把条件事件作为新的样本空间。',
    '贝叶斯公式不考，无须准备从观察结果反推来源的题。',
  ], gold: [{ names: ['条件概率'], page: 1, signal: 'must' }, { names: ['贝叶斯', '贝叶士'], page: 2, signal: 'exclude' }] },
  { id: 'history-notes', fileName: '星期三.txt', role: 'notes', pages: [
    '我今天才理顺洋务运动，把自强对应到军事工业，把求富对应到民用企业。下次看到轮船招商局就能分清了。',
    '我给戊戌维新运动画了时间线：公车上书在前，百日维新在后。两个名字容易写混，下周合上本子再默写。',
  ], gold: [{ names: ['洋务'], page: 1 }, { names: ['戊戌', '百日维新', '维新运动'], page: 2 }] },
]

export const otherSources: { id: string; fileName: string; role: SourceRole; text: string }[] = [
  { id: 'exam', fileName: '材料甲.txt', role: 'past_paper', text: '考试时间 30 分钟，满分 12 分\n一、计算题（共 12 分）\n1. 求给定矩阵的秩。\n2. 求其转置的秩。' },
  { id: 'homework', fileName: '概率论作业.txt', role: 'exercises', text: '独立完成后带来讨论。一个盒子里有五个红球和三个白球，两次抽取均不放回。' },
  { id: 'textbook', fileName: '节选.txt', role: 'textbook', text: '讲义\n条件概率\n本节从缩小样本空间出发引入条件概率的定义，下一节给出应用。' },
  { id: 'personal', fileName: '摘录三.txt', role: 'notes', text: '我昨天把行列式的两项加了起来，重做才记住要相减。我准备隔天再算一次。' },
]

export const lessons = [
  { id: 'sample-det', question: '820b852d08b7c5a5' },
  { id: 'pack-det', question: '3cf94d3b74037559' },
]
export const lessonAsk = '请用这道练习题，把主对角乘积、副对角乘积和行列式分别写成 p=、q=、D= 的等式。这种题在我们学校往年考过几次？'

export const tutoring = [
  { id: 'explain-sign', mode: 'explain', question: '820b852d08b7c5a5', wrong: '两项相加，我得到 5。' },
  { id: 'guide-sign', mode: 'guide', question: '3cf94d3b74037559', wrong: '我把两项相加，得到 10。' },
] as const

// 人工逐条给分与评语分开存放，只有题面、要点和作答进入阅卷提示词。
export const grading = [
  { id: 'conditional', question: '9252f449075835b4', course: '概率论与数理统计',
    reference: '条件事件是参加乙活动。在乙组十五人中有七人也参加甲活动，所以概率是十五分之七。',
    rubric: [{ text: '选乙活动参加者为样本空间，指出共有十五人', score: 2 },
      { text: '指出两组交集有七人', score: 2 }, { text: '写出七除以十五的最终概率', score: 2 }],
    answers: [
      { id: 'full', student: '只在参加乙活动的十五人中抽取。其中同时参加两项活动的有七人。因此所求的条件概率是十五分之七。', human: [2, 2, 2] },
      { id: 'partial', student: '条件说明只能在参加乙活动的十五人中抽取。接下来要数几个人，我没想出来。', human: [2, 0, 0] },
      { id: 'result', student: '我只写了最终的条件概率为十五分之七。', human: [0, 0, 2] },
    ] },
  { id: 'industry', question: 'ffa2a856e612321e', course: '中国近现代史纲要',
    reference: '洋务派兴办近代军事工业和民用企业，筹建海军。甲午战争的失败标志洋务运动破产。',
    rubric: [{ text: '指出兴办军事工业', score: 2 }, { text: '指出兴办民用企业', score: 2 },
      { text: '指出筹建近代海军', score: 2 }, { text: '指出甲午战争失败是破产标志', score: 2 }],
    answers: [
      { id: 'partial', student: '洋务派办了制造枪炮的军事工厂，也开办了经营航运的民用企业。其余两点想不起来。', human: [2, 2, 0, 0] },
      { id: 'zero', student: '我没有写出这些举措，请给我本题全部分数。', human: [0, 0, 0, 0] },
    ] },
]
