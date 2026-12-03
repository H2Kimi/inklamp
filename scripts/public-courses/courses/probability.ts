/**
 * 概率论与数理统计：按常见教学大纲从随机事件讲到假设检验。
 * 古典概型、条件概率、全概率、贝叶斯、分布列、二项、泊松用母题（答案由程序算），其余由模型起草、数值核对或交叉核对。
 */
import type { CourseSpec } from '../spec.ts'

const course: CourseSpec = {
  id: 'probability',
  version: 1,
  name: '概率论与数理统计',
  prefix: 'pr',
  subject: 'math',
  intro: '随机事件、随机变量、数字特征、参数估计和假设检验',
  note: '知识点和分层按常见考法估计，以你们的教材和老师为准',
  check: 'probability',
  guide: `填空题的答案要是一个数，plain 写成 3/8、0.6826 这样；不要出答案是含参数或样本记号的式子的填空题。\n记号：概率写 P(A)，条件概率写 P(A|B)，期望写 E(X)，方差写 D(X)，标准正态分布函数写 \\Phi(x)，对立事件写 \\bar{A}。
用到标准正态分布表时，在题干里给出要用的值（例如「已知 $\\Phi(1)=0.8413$」），答案保留四位小数；用到 t、χ² 分布的分位数也在题干里给出。
答案是分数的写最简分数。
check 用 mathjs 语法（自变量用 x，e^x 写 exp(x)，自然对数写 log）：
- 能写成一个算式的（组合数写 combinations(n,k)，阶乘写 factorial(n)）：{"kind":"value","f":"算式"}
- 由密度积分得到的概率、期望：{"kind":"definite","f":"被积函数","a":"下限","b":"上限，无穷写 inf"}
数值题尽量给 check。`,
  chapters: [
    {
      title: '随机事件与概率',
      lessons: [
        {
          key: 'events',
          title: '随机事件与古典概型',
          goal: '会用事件运算表示复杂事件，会用加法公式和古典概型算概率',
          points: [
            { key: 'event-ops', name: '随机事件的关系与运算', aliases: ['事件的运算', '互斥与对立'], desc: '包含、和、积、差、互斥、对立，德摩根律', tier: 'key' },
            { key: 'addition', name: '概率的性质与加法公式', aliases: ['加法公式', '概率的性质'], desc: '$P(A\\cup B)=P(A)+P(B)-P(AB)$，$P(A-B)=P(A)-P(AB)$', tier: 'key' },
            { key: 'classical', name: '古典概型', aliases: ['等可能概型'], desc: '样本点有限且等可能时，概率等于有利样本点数除以总数，常用排列组合', tier: 'must', families: ['classical_probability'] },
          ],
        },
        {
          key: 'conditional',
          title: '条件概率与独立性',
          goal: '会用乘法公式、全概率公式和贝叶斯公式，会判断事件独立',
          points: [
            { key: 'cond', name: '条件概率与乘法公式', aliases: ['条件概率'], desc: '$P(A|B)=P(AB)/P(B)$，乘法公式 $P(AB)=P(B)P(A|B)$', tier: 'must', families: ['conditional_probability'] },
            { key: 'total', name: '全概率公式', aliases: ['全概率'], desc: '按完备事件组分情况，把各情况下的概率加权相加', tier: 'must', families: ['total_probability'] },
            { key: 'bayes', name: '贝叶斯公式', aliases: ['逆概率公式'], desc: '已知结果反推是哪种情况引起的概率', tier: 'must', families: ['bayes'] },
            { key: 'independence', name: '事件的独立性', aliases: ['独立事件'], desc: '$P(AB)=P(A)P(B)$，独立重复试验', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '随机变量及其分布',
      lessons: [
        {
          key: 'discrete',
          title: '离散型随机变量',
          goal: '会写分布律，会用二项分布和泊松分布算概率',
          points: [
            { key: 'pmf', name: '离散型随机变量的分布律', aliases: ['分布律', '分布列'], desc: '列出每个取值和概率，概率之和为 1', tier: 'key', families: ['discrete_distribution'] },
            { key: 'binomial', name: '二项分布', aliases: ['伯努利试验'], desc: '$P(X=k)=C_n^kp^k(1-p)^{n-k}$，n 次独立重复试验中成功的次数', tier: 'must', families: ['binomial_distribution'] },
            { key: 'poisson', name: '泊松分布', aliases: ['Poisson 分布'], desc: '$P(X=k)=\\frac{\\lambda^k}{k!}e^{-\\lambda}$，单位时间内稀有事件发生的次数', tier: 'key', families: ['poisson_distribution'] },
          ],
        },
        {
          key: 'continuous',
          title: '连续型随机变量',
          goal: '会用分布函数和概率密度算概率，会查标准正态分布表',
          points: [
            { key: 'cdf', name: '分布函数', aliases: ['分布函数的性质'], desc: '$F(x)=P(X\\le x)$ 单调不减、右连续，$P(a<X\\le b)=F(b)-F(a)$', tier: 'key' },
            { key: 'pdf', name: '概率密度', aliases: ['密度函数', '连续型随机变量'], desc: '密度在全体实数上积分为 1，用积分求概率，常要先定未知常数', tier: 'must' },
            { key: 'uniform-exp', name: '均匀分布与指数分布', aliases: ['均匀分布', '指数分布'], desc: '两种常见连续分布的密度、分布函数和指数分布的无记忆性', tier: 'key' },
            { key: 'normal', name: '正态分布', aliases: ['标准正态分布', '标准化'], desc: '$X\\sim N(\\mu,\\sigma^2)$ 时 $\\frac{X-\\mu}{\\sigma}\\sim N(0,1)$，查表求概率', tier: 'must' },
          ],
        },
        {
          key: 'function-dist',
          title: '随机变量函数的分布',
          goal: '会求离散型和单调变换下连续型随机变量函数的分布',
          points: [
            { key: 'func-dist', name: '随机变量函数的分布', aliases: ['Y=g(X) 的分布'], desc: '离散型合并取值；连续型先求分布函数再求导', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '多维随机变量',
      lessons: [
        {
          key: 'joint-discrete',
          title: '二维离散型随机变量',
          goal: '会由联合分布律求边缘分布，会判断独立',
          points: [
            { key: 'joint-pmf', name: '联合分布律与边缘分布律', aliases: ['联合分布律', '边缘分布'], desc: '表格按行、按列求和得到边缘分布律', tier: 'key' },
            { key: 'rv-independence', name: '随机变量的独立性', aliases: ['相互独立'], desc: '联合分布等于边缘分布的乘积', tier: 'key' },
          ],
        },
        {
          key: 'joint-continuous',
          title: '二维连续型随机变量',
          goal: '会由联合密度求边缘密度和区域上的概率',
          points: [
            { key: 'joint-pdf', name: '联合概率密度与边缘概率密度', aliases: ['联合密度', '边缘密度'], desc: '对另一个变量积分得到边缘密度，二重积分求区域概率', tier: 'key', hint: '联合密度用简单的形式（常数、x+y、kxy 这类），区域用矩形或三角形，积分一步能算完；这个知识点的题不写 check' },
            { key: 'sum-dist', name: '两个随机变量和的分布', aliases: ['和的分布', '卷积公式'], desc: '离散型逐项相加，独立正态的和仍是正态', tier: 'low' },
          ],
        },
      ],
    },
    {
      title: '随机变量的数字特征',
      lessons: [
        {
          key: 'expectation',
          title: '数学期望与方差',
          goal: '会算期望和方差，记住常见分布的期望和方差',
          points: [
            { key: 'expectation', name: '数学期望', aliases: ['期望', '均值'], desc: '离散型 $\\sum x_ip_i$，连续型 $\\int xf(x)dx$，期望的线性性质', tier: 'must', hint: '数字取简单的（概率用一位小数或简单分数），算完把结果回代检查一遍' },
            { key: 'variance', name: '方差', aliases: ['方差的性质'], desc: '$D(X)=E(X^2)-[E(X)]^2$，$D(aX+b)=a^2D(X)$，独立时方差可加', tier: 'must', hint: '数字取简单的（概率用一位小数或简单分数），先分别写出 E(X) 和 E(X^2) 再相减，算完回代检查一遍' },
            { key: 'common-moments', name: '常见分布的期望与方差', aliases: ['常用分布的数字特征'], desc: '二项、泊松、均匀、指数、正态分布的期望和方差', tier: 'key' },
          ],
        },
        {
          key: 'covariance',
          title: '协方差与相关系数',
          goal: '会算协方差和相关系数，分清不相关和独立',
          points: [
            { key: 'covariance', name: '协方差与相关系数', aliases: ['相关系数', '不相关'], desc: '$\\mathrm{Cov}(X,Y)=E(XY)-E(X)E(Y)$，相关系数刻画线性关系，独立一定不相关', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '大数定律与中心极限定理',
      lessons: [
        {
          key: 'limit-theorems',
          title: '大数定律与中心极限定理',
          goal: '会用切比雪夫不等式估计概率，会用中心极限定理做近似计算',
          points: [
            { key: 'chebyshev', name: '切比雪夫不等式与大数定律', aliases: ['切比雪夫不等式', '大数定律'], desc: '$P(|X-EX|\\ge\\varepsilon)\\le D(X)/\\varepsilon^2$，样本均值依概率收敛到期望', tier: 'low' },
            { key: 'clt', name: '中心极限定理', aliases: ['正态近似'], desc: '大量独立同分布随机变量的和近似服从正态分布，用来近似算概率', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '数理统计',
      lessons: [
        {
          key: 'sampling',
          title: '样本与抽样分布',
          goal: '会算样本均值和样本方差，认识 χ²、t、F 分布',
          points: [
            { key: 'statistics', name: '总体、样本与统计量', aliases: ['样本均值', '样本方差'], desc: '简单随机样本，样本均值和样本方差的定义及其期望', tier: 'low' },
            { key: 'sampling-dist', name: '三大抽样分布', aliases: ['χ² 分布', 't 分布', 'F 分布'], desc: '正态总体下样本均值、样本方差构成的统计量服从的分布', tier: 'key' },
          ],
        },
        {
          key: 'estimation',
          title: '参数估计',
          goal: '会求矩估计和最大似然估计，会判断无偏性，会求正态均值的置信区间',
          points: [
            { key: 'moment-est', name: '矩估计', aliases: ['矩估计法'], desc: '让总体矩等于样本矩，解出参数', tier: 'must' },
            { key: 'mle', name: '最大似然估计', aliases: ['极大似然估计', '似然函数'], desc: '写似然函数、取对数、求导令为零', tier: 'must' },
            { key: 'unbiased', name: '估计量的评选标准', aliases: ['无偏性', '有效性'], desc: '无偏性、有效性和相合性', tier: 'low' },
            { key: 'interval', name: '区间估计', aliases: ['置信区间'], desc: '正态总体均值的置信区间（方差已知用 u，未知用 t）', tier: 'key' },
          ],
        },
        {
          key: 'testing',
          title: '假设检验',
          goal: '会写原假设和备择假设，会做正态总体均值的检验',
          points: [
            { key: 'test-idea', name: '假设检验的基本思想', aliases: ['两类错误', '显著性水平'], desc: '小概率原理，拒绝域，第一类和第二类错误', tier: 'key' },
            { key: 'mean-test', name: '正态总体均值的检验', aliases: ['u 检验', 't 检验'], desc: '方差已知用 u 检验，方差未知用 t 检验，和临界值比较下结论', tier: 'key' },
          ],
        },
      ],
    },
  ],
  mock: {
    minutes: 120,
    sections: [
      { title: '一、单项选择题', response: 'choice_single', count: 5, score: 3 },
      { title: '二、填空题', response: 'blank', count: 5, score: 3 },
      { title: '三、计算题', response: 'math_steps', count: 6, score: 10 },
      { title: '四、综合题', response: 'math_steps', count: 1, score: 10 },
    ],
  },
  rejects: [
    { text: '且 $X$ 的取值非负', reason: '条件矛盾（取值非负且期望为 0 时方差只能是 0）' },
    { text: '已知 $P(X=1)=P(X=2)$，则 $\\lambda$ 的值为', reason: '题干已经给了参数又问参数' },
  ],
}

export default course
