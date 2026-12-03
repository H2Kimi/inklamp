/**
 * 高等数学（上）：一元函数微积分和常微分方程初步。大纲按常见教学顺序自编，分层按常见考法估计。
 * 高数母题（M2-K）合并前，题目全部由模型起草、程序数值核对或交叉核对；合并后练习页自动出换数题。
 */
import type { CourseSpec } from '../spec.ts'

const course: CourseSpec = {
  id: 'calculus-1',
  version: 1,
  name: '高等数学（上）',
  prefix: 'ca',
  subject: 'math',
  intro: '极限、导数、积分和微分方程，从函数讲到二阶常系数方程',
  note: '知识点和分层按常见考法估计，以你们的教材和老师为准',
  check: 'calculus',
  guide: `填空题的答案要是一个具体的数（例如某点的导数值、定积分的值、极限值），plain 写成 1/2、-3、e^2 这样；不要出答案是含 x 的式子的填空题。\n记号：自然对数写 \\ln，反三角写 \\arcsin、\\arctan；导数写 y' 或 \\frac{dy}{dx}；不定积分答案要带 +C。
check 用 mathjs 语法（自变量用 x，自然对数写 log，e^x 写 exp(x)，反正切写 atan，反正弦写 asin，π 写 pi）：
- 求导：{"kind":"derivative","f":"被求导的函数","order":1 或 2,"at":"求某点导数值时写这个点，否则不写"}；value 写导函数（或导数值）
- 不定积分：{"kind":"antiderivative","f":"被积函数"}；value 写一个原函数（不带 C）
- 定积分：{"kind":"definite","f":"被积函数","a":"下限","b":"上限"}；value 写积分值
- 极限：{"kind":"limit","f":"函数","to":"趋向的点，无穷写 inf"}；value 写极限值
- 其他能写成一个算式的：{"kind":"value","f":"算式"}
求导、积分、极限的计算题和填空题尽量给 check。`,
  chapters: [
    {
      title: '函数与极限',
      lessons: [
        {
          key: 'limit-basic',
          title: '函数与数列极限',
          goal: '分清函数的几种基本性质，会用定义的思路判断数列极限',
          points: [
            { key: 'function', name: '函数的基本性质', aliases: ['奇偶性', '单调性', '周期性', '有界性'], desc: '奇偶、单调、周期、有界四种性质的判断，以及复合函数、反函数的写法', tier: 'low' },
            { key: 'seq-limit', name: '数列极限的概念与性质', aliases: ['收敛数列'], desc: '数列收敛的含义，收敛数列的唯一性、有界性和保号性', tier: 'low' },
          ],
        },
        {
          key: 'limit-calc',
          title: '极限的计算',
          goal: '会用四则运算、两个重要极限和等价无穷小算常见极限',
          points: [
            { key: 'limit-rules', name: '极限的四则运算', aliases: ['有理分式的极限', '∞/∞ 型极限'], desc: '和差积商的极限法则，分式在无穷远处按最高次幂比较', tier: 'key' },
            { key: 'two-limits', name: '两个重要极限', aliases: ['重要极限'], desc: '$\\lim_{x\\to0}\\frac{\\sin x}{x}=1$ 和 $\\lim_{x\\to\\infty}(1+\\frac1x)^x=e$ 及其变形', tier: 'must' },
            { key: 'infinitesimal', name: '无穷小的比较与等价替换', aliases: ['等价无穷小'], desc: '高阶、同阶、等价无穷小，乘除因子里用等价无穷小替换', tier: 'must' },
          ],
        },
        {
          key: 'continuity',
          title: '函数的连续性',
          goal: '会判断连续和间断点的类型，会用零点定理说明方程有根',
          points: [
            { key: 'continuous', name: '函数的连续性', aliases: ['分段函数的连续性'], desc: '在一点连续的定义（极限等于函数值），分段函数在分界点求参数', tier: 'key', hint: '分段函数求参数的题：先把左右两段在分界点的极限算好、让它们相等（可以设两个参数 a、b），再出题；出完把左右极限再算一遍', think: true },
            { key: 'discontinuity', name: '间断点及其分类', aliases: ['可去间断点', '跳跃间断点', '无穷间断点'], desc: '按左右极限是否存在、是否相等把间断点分成第一类和第二类', tier: 'must',
              manual: [{
                type: 'blank',
                stem: '设 $f(x)=\\begin{cases}\\dfrac{\\sin 2x}{x},&x<0,\\\\ x+1,&x\\ge 0,\\end{cases}$ 则 $x=0$ 是 $f(x)$ 的____间断点（填「可去」「跳跃」或「无穷」）。',
                answer: '跳跃',
                plain: '跳跃',
                solution: '左极限：$\\lim_{x\\to0^-}\\dfrac{\\sin2x}{x}=2$。\n右极限：$\\lim_{x\\to0^+}(x+1)=1$。\n左右极限都存在但不相等，所以 $x=0$ 是跳跃间断点（第一类间断点）。\n答案：跳跃',
              }] },
            { key: 'closed-interval', name: '闭区间上连续函数的性质', aliases: ['零点定理', '介值定理', '最值定理'], desc: '最值定理、介值定理和零点定理，用来证明方程在区间内有根', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '导数与微分',
      lessons: [
        {
          key: 'derivative-def',
          title: '导数的概念',
          goal: '会用定义求导数和判断可导，知道可导与连续的关系',
          points: [
            { key: 'derivative-def', name: '导数的定义', aliases: ['导数定义求极限', '切线方程'], desc: '导数是增量比的极限，几何意义是切线斜率，会写切线方程', tier: 'must' },
            { key: 'diff-cont', name: '可导与连续的关系', aliases: ['左右导数'], desc: '可导一定连续，连续不一定可导；分段函数在分界点用左右导数判断', tier: 'key' },
          ],
        },
        {
          key: 'derivative-rules',
          title: '求导法则',
          goal: '熟练求初等函数、复合函数、隐函数和参数方程的导数',
          points: [
            { key: 'chain-rule', name: '复合函数求导', aliases: ['求导法则', '链式法则', '四则运算求导'], desc: '和差积商的求导公式，复合函数由外到内逐层求导', tier: 'must' },
            { key: 'implicit', name: '隐函数求导', aliases: ['对数求导法'], desc: '方程两边同时对 x 求导，把 y 看成 x 的函数；幂指函数先取对数', tier: 'key' },
            { key: 'parametric', name: '参数方程求导', aliases: ['参数方程的导数'], desc: '$\\frac{dy}{dx}=\\frac{y\'(t)}{x\'(t)}$，二阶导数再对 t 求一次除以 x\'(t)', tier: 'key' },
          ],
        },
        {
          key: 'higher-diff',
          title: '高阶导数与微分',
          goal: '会求二阶导数和简单的 n 阶导数，会写函数的微分',
          points: [
            { key: 'higher-derivative', name: '高阶导数', aliases: ['二阶导数', 'n 阶导数'], desc: '逐次求导，常见函数的 n 阶导数规律', tier: 'key' },
            { key: 'differential', name: '函数的微分', aliases: ['微分'], desc: '$dy=f\'(x)dx$，微分与增量的关系和近似计算', tier: 'low' },
          ],
        },
      ],
    },
    {
      title: '微分中值定理与导数的应用',
      lessons: [
        {
          key: 'mvt',
          title: '中值定理与洛必达法则',
          goal: '会验证中值定理的条件，会用洛必达法则求未定式极限',
          points: [
            { key: 'mean-value', name: '罗尔定理与拉格朗日中值定理', aliases: ['中值定理', '微分中值定理'], desc: '两个定理的条件和结论，用来证明等式、不等式和根的存在', tier: 'key' },
            { key: 'lhopital', name: '洛必达法则', aliases: ['未定式的极限', '0/0 型极限'], desc: '0/0 和 ∞/∞ 型分子分母分别求导再求极限，其他未定式先化成这两种', tier: 'must' },
          ],
        },
        {
          key: 'monotone',
          title: '单调性与极值',
          goal: '会用导数求单调区间、极值和闭区间上的最值',
          points: [
            { key: 'monotonicity', name: '函数的单调性', aliases: ['单调区间'], desc: '导数正负决定增减，用单调性证明不等式', tier: 'key' },
            { key: 'extremum', name: '函数的极值与最值', aliases: ['极值', '最大值最小值'], desc: '驻点和不可导点是可疑点，用一阶或二阶导数判断极值，比较端点求最值', tier: 'must' },
          ],
        },
        {
          key: 'concavity',
          title: '凹凸性、渐近线与泰勒公式',
          goal: '会求凹凸区间、拐点和渐近线，知道泰勒公式的形式',
          points: [
            { key: 'concave', name: '曲线的凹凸性与拐点', aliases: ['拐点', '凹凸区间'], desc: '二阶导数正负决定凹凸，二阶导数变号的点是拐点', tier: 'key' },
            { key: 'asymptote', name: '曲线的渐近线', aliases: ['水平渐近线', '垂直渐近线', '斜渐近线'], desc: '水平、垂直和斜渐近线的求法', tier: 'low', hint: '有理分式：分母为零、分子不为零的点给垂直渐近线；分子比分母高一次时有斜渐近线，这时没有水平渐近线。算完把每条渐近线逐条列出来再数' },
            { key: 'taylor', name: '泰勒公式', aliases: ['麦克劳林公式'], desc: '在一点附近用多项式逼近函数，常见函数的麦克劳林展开', tier: 'low' },
          ],
        },
      ],
    },
    {
      title: '不定积分',
      lessons: [
        {
          key: 'antiderivative',
          title: '原函数与基本积分公式',
          goal: '理解原函数，记住基本积分表，会直接积分',
          points: [
            { key: 'indefinite', name: '不定积分的概念与基本公式', aliases: ['原函数', '基本积分表'], desc: '原函数加任意常数就是不定积分，基本积分表和线性性质', tier: 'key', hint: '已知 ∫f(x)dx=F(x)+C 问 f 的题，check 的 f 写 F 本身、kind 写 derivative（求 f 在某点的值写 at；求 f 的导数写 order: 2）' },
          ],
        },
        {
          key: 'substitution',
          title: '换元积分法',
          goal: '会凑微分和三角代换、根式代换',
          points: [
            { key: 'sub-first', name: '第一类换元法', aliases: ['凑微分法'], desc: '把被积式凑成 $f(\\varphi(x))\\varphi\'(x)dx$，换成对 $\\varphi(x)$ 积分', tier: 'must' },
            { key: 'sub-second', name: '第二类换元法', aliases: ['三角代换', '根式代换'], desc: '令 $x=\\varphi(t)$ 去掉根号，积完再换回 x', tier: 'key' },
          ],
        },
        {
          key: 'by-parts',
          title: '分部积分与有理函数积分',
          goal: '会选 u 和 dv 做分部积分，会拆简单的有理分式',
          points: [
            { key: 'parts', name: '分部积分法', aliases: ['分部积分'], desc: '$\\int u\\,dv=uv-\\int v\\,du$，按「反对幂三指」选 u', tier: 'must' },
            { key: 'rational', name: '有理函数的积分', aliases: ['部分分式'], desc: '把真分式拆成部分分式再逐项积分', tier: 'low' },
          ],
        },
      ],
    },
    {
      title: '定积分',
      lessons: [
        {
          key: 'definite',
          title: '定积分与微积分基本定理',
          goal: '会求变上限积分的导数，会用牛顿—莱布尼茨公式算定积分',
          points: [
            { key: 'definite-def', name: '定积分的概念与性质', aliases: ['定积分的性质', '积分中值定理'], desc: '定积分是和式的极限，线性、可加性、比较性质和积分中值定理', tier: 'low' },
            { key: 'variable-upper', name: '变上限积分及其导数', aliases: ['积分上限函数'], desc: '$\\frac{d}{dx}\\int_a^{x}f(t)dt=f(x)$，上限是复合函数时乘内层导数，常和洛必达法则一起考', tier: 'must' },
            { key: 'newton-leibniz', name: '牛顿—莱布尼茨公式', aliases: ['微积分基本公式'], desc: '定积分等于原函数在上下限的差', tier: 'must' },
          ],
        },
        {
          key: 'definite-calc',
          title: '定积分的计算与反常积分',
          goal: '会用换元、分部和对称性算定积分，会判断简单反常积分的敛散',
          points: [
            { key: 'definite-methods', name: '定积分的换元法与分部积分法', aliases: ['定积分换元', '奇偶函数的积分'], desc: '换元要换限，分部积分照搬到定积分；对称区间上奇函数积分为 0', tier: 'key' },
            { key: 'improper', name: '反常积分', aliases: ['广义积分', '无穷限积分'], desc: '积分区间无穷或被积函数无界时按极限定义，判断收敛并求值', tier: 'low',
              manual: [{
                type: 'math_steps',
                stem: '计算反常积分 $\\displaystyle\\int_0^{+\\infty}\\frac{1}{x^2+2x+2}\\,dx$。',
                answer: '$\\dfrac{\\pi}{4}$',
                plain: 'pi/4',
                solution: '1. 配方：$x^2+2x+2=(x+1)^2+1$。\n2. 被积函数的一个原函数是 $\\arctan(x+1)$。\n3. $\\displaystyle\\int_0^{b}\\frac{dx}{(x+1)^2+1}=\\arctan(b+1)-\\arctan1$。\n4. 令 $b\\to+\\infty$，$\\arctan(b+1)\\to\\dfrac{\\pi}{2}$，积分收敛，值为 $\\dfrac{\\pi}{2}-\\dfrac{\\pi}{4}=\\dfrac{\\pi}{4}$。\n答案：$\\dfrac{\\pi}{4}$',
                rubric: [{ text: '分母配方成 (x+1)^2+1', score: 3 }, { text: '写出原函数 arctan(x+1) 并按极限定义写出积分', score: 3 }, { text: '取极限得 π/4，说明收敛', score: 4 }],
              }] },
          ],
        },
      ],
    },
    {
      title: '定积分的应用',
      lessons: [
        {
          key: 'application',
          title: '面积与旋转体体积',
          goal: '会画图定上下限，求平面图形面积和旋转体体积',
          points: [
            { key: 'area', name: '平面图形的面积', aliases: ['面积'], desc: '先求交点定区间，面积等于上曲线减下曲线的积分', tier: 'must' },
            { key: 'volume', name: '旋转体的体积', aliases: ['体积'], desc: '绕 x 轴旋转用 $\\pi\\int y^2dx$，绕 y 轴可以用柱壳法', tier: 'key' },
          ],
        },
      ],
    },
    {
      title: '微分方程',
      lessons: [
        {
          key: 'ode-first',
          title: '一阶微分方程',
          goal: '会解可分离变量方程和一阶线性方程，会用初始条件求特解',
          points: [
            { key: 'separable', name: '可分离变量的微分方程', aliases: ['分离变量法'], desc: '把 x 和 y 分到等号两边各自积分', tier: 'must' },
            { key: 'first-linear', name: '一阶线性微分方程', aliases: ['常数变易法'], desc: '$y\'+P(x)y=Q(x)$ 用通解公式或常数变易法', tier: 'must' },
          ],
        },
        {
          key: 'ode-second',
          title: '二阶常系数线性微分方程',
          goal: '会用特征方程写齐次方程的通解，会设简单的特解',
          points: [
            { key: 'second-homo', name: '二阶常系数齐次线性方程', aliases: ['特征方程'], desc: '按特征根是相异实根、重根还是共轭复根写通解', tier: 'key' },
            { key: 'second-nonhomo', name: '二阶常系数非齐次线性方程', aliases: ['待定系数法', '特解'], desc: '右端是多项式乘指数时按特征根设特解，通解等于齐次通解加特解', tier: 'low' },
          ],
        },
      ],
    },
  ],
  rejects: [
    { text: '确定（$y>0$），求 $\\dfrac{dy}{dx}$，并求曲线在点 $(0,1)$ 处的切线方程', reason: '点 (0,1) 不在曲线上' },
    { text: '则 $x=0$ 是 $f(x)$ 的间断点', reason: '这个函数在 x=0 连续，题干前提不对' },
    { text: '计算反常积分 $\\int_1^{+\\infty} \\frac{1}{x^2 + 2x + 2} \\, dx$', reason: '答案应为 π/2 − arctan 2，两次作答错得一样' },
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
}

export default course
