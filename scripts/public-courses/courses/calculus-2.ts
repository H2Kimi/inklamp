import type { CourseSpec } from '../spec.ts'

const course: CourseSpec = {
  id: 'calculus-2',
  version: 1,
  prefix: 'gc2',
  name: '高等数学（下）',
  subject: 'math',
  check: 'calculus',
  intro: '从向量和空间图形出发，学习多元函数、重积分、曲线曲面积分和无穷级数。',
  note: '知识点和分层按常见考法估计，以你们的教材和老师为准。',
  guide: '单选优先考方法或适用条件；如考数值，四个选项要互不等价。填空和非母题计算题尽量只求一个准确的实数。数值题给出 mathjs 可复算的 check，kind 为 value 时 f 要代入题中数据而不是直接写答案；定积分能降成一元的用 {kind:"definite", f:"含 x 的被积函数", a:"下限", b:"上限"}。填空的 plain 和 value 均用便于输入的式子。简答请解释判据和适用条件，写出 2 至 4 条可分别给分的要点，共 10 分。',
  chapters: [
    { title: '向量代数与空间解析几何', lessons: [
      { key: 'vectors', title: '用向量算角度、面积和法向量', goal: '会从坐标分辨点积与叉积，并选择合适的积描述几何关系。', points: [
        { key: 'products', name: '向量的数量积与向量积', desc: '点积联系长度和夹角，叉积的方向垂直于两向量，其模等于所张平行四边形的面积。', tier: 'must', requireCheck: true, hint: '三题各用不同情境和向量。单选考点积的几何含义，填空求 (2,-1,0) 和 (3,0,4) 的点积，计算题给另外两个向量求三角形面积，根号用 sqrt。' },
      ] },
      { key: 'space', title: '在空间中定位直线、平面和曲面', goal: '会用方向向量、法向量与截面描述空间图形。', points: [
        { key: 'planes', name: '空间直线、平面与距离', desc: '直线用方向向量表示，平面用法向量表示。从点到平面的距离是位移在单位法向量上的投影长度。', tier: 'key', requireCheck: true, hint: '计算题求点到平面的距离，直接用法向量的模作分母。填空用参数式 x=1+2t、y=2+t、z=-1+t 与平面 x+y+z=10 求交点的 x 坐标，check 由原式代入算出；不写对称式。' },
        { key: 'surfaces', name: '柱面与二次曲面的截面', desc: '固定一个坐标得到平面截线，观察截线随坐标的变化识别柱面、椭球面或抛物面。', tier: 'low', types: ['choice_single', 'blank', 'short_text'], hint: '以截面为出发点识图，简答要求说明截线如何随高度变化。' },
      ] },
    ] },
    { title: '多元函数微分', lessons: [
      { key: 'partials', title: '固定一个变量，再看总变化', goal: '会求偏导与混合偏导，能用全微分近似两个变量同时变化的影响。', points: [
        { key: 'partial', name: '一阶偏导数与混合偏导数', desc: '求一个变量的偏导时固定其他变量，混合偏导要看清求导次序。', tier: 'must', families: ['partial_derivative'] },
        { key: 'differential', name: '全微分与线性近似', desc: '函数在一点可微时，两个偏导分别乘以相应增量后相加，给出总变化的线性主部。', tier: 'must', families: ['total_differential'] },
      ] },
      { key: 'chain', title: '沿变量的依赖关系求导', goal: '能给复合关系画依赖图，能对隐式关系两边同时求导。', points: [
        { key: 'chain', name: '多元复合函数与隐函数求导', desc: '沿每条依赖路径把导数相乘再相加；隐式关系求导后，解出所求的导数。', tier: 'must', requireCheck: true, hint: '计算题用隐式关系，在给定的、确实位于曲面上的点求一个偏导数的值。填空只求复合函数沿路径在某点的导数值。' },
      ] },
      { key: 'gradient', title: '沿指定方向，函数变化有多快', goal: '会把方向向量化成单位向量，再用它与梯度求方向导数。', prereqs: ['vectors'], points: [
        { key: 'gradient', name: '梯度及其几何意义', desc: '梯度把各坐标方向的偏导排成向量。在梯度非零的点，它指向函数增长最快的方向。', tier: 'key', families: ['gradient'] },
        { key: 'direction', name: '方向导数', desc: '在可微点，把梯度和给定方向的单位向量做点积，得到沿该方向每单位长度的变化率。', tier: 'must', families: ['directional_derivative'] },
      ] },
      { key: 'extrema', title: '比较驻点与约束下的候选点', goal: '会用二阶偏导判别驻点，能在一个光滑约束下列乘数方程。', points: [
        { key: 'stationary', name: '二元函数驻点的判别', desc: '求出两个一阶偏导都为零的点，再用二阶偏导组成的判别式区分极值与鞍点。', tier: 'key', types: ['choice_single', 'blank', 'short_text'], hint: '简答要区别判别式为零和确有鞍点；填空可让求某驻点处判别式的数值。' },
        { key: 'lagrange', name: '拉格朗日乘数法与条件极值', desc: '把目标函数梯度与约束梯度平行的条件和约束联立，最后在可行点上比较函数值。', tier: 'key', families: ['lagrange_extrema'] },
      ] },
    ] },
    { title: '重积分', lessons: [
      { key: 'double', title: '画出区域再写二重积分', goal: '能用截线确定内外积分限，遇到圆形区域会考虑换成极坐标。', points: [
        { key: 'double', name: '二重积分的区域与积分次序', desc: '先看区域向外层坐标轴的投影，再用一条截线读内层上下限。', tier: 'must', families: ['double_integral'], hint: '填空仅求一个数：给三角形的三个具体顶点求其面积，空写在公式之外。单选考先后次序。' },
        { key: 'polar', name: '极坐标下的面积元', desc: '极坐标的面积元含有半径因子，角度范围和射线的起止半径由区域决定。', tier: 'must', requireCheck: true, hint: '计算题用圆盘或扇形求径向函数的二重积分，check 积掉角变量后只积半径。' },
      ] },
      { key: 'triple', title: '用截面把体积分层', goal: '能用平行截面确定三重积分的界限，算出体积或总质量。', points: [
        { key: 'triple', name: '三重积分与截面法', desc: '在每一高度对截面先积一次，再沿高度累加；质量要把密度乘进体积元。', tier: 'key', requireCheck: true, hint: '计算题求切片面积容易算出的空间区域的体积或总质量，核对式沿高度做一元积分。' },
      ] },
    ] },
    { title: '曲线积分与曲面积分', lessons: [
      { key: 'curves', title: '沿曲线计算质量和功', goal: '能根据弧长或位移选择曲线积分的写法，并处理方向。', points: [
        { key: 'arclength', name: '对弧长的曲线积分', desc: '把曲线参数代入密度，用速度向量的模把参数增量换成弧长元。', tier: 'key', requireCheck: true, hint: '计算题沿一段明确给定的参数曲线积分标量密度，给出参数范围，换成参数后做一元定积分核对。' },
        { key: 'green', name: '有向曲线积分与格林公式', desc: '反向走会改变对坐标积分的符号。平面正向闭曲线的环流可化成区域上的二重积分。', tier: 'must', requireCheck: true, hint: '计算题给定逆时针或顺时针的简单闭曲线及光滑向量场，用格林公式算环流。' },
      ] },
      { key: 'flux', title: '区分曲面上的面积与通量', goal: '能写图形曲面的面积元，能用指定法向定通量的符号。', points: [
        { key: 'area', name: '第一类曲面积分与面积元', desc: '投影面积要乘以由曲面斜率决定的伸缩因子，再和曲面密度相乘。', tier: 'key', requireCheck: true, hint: '计算题在矩形投影上对一小块倾斜平面求面积或质量。' },
        { key: 'flux', name: '曲面通量与高斯公式', desc: '通量取决于法向。闭合曲面的外向通量等于内部散度的体积分。', tier: 'key', requireCheck: true, hint: '计算题用散度为常数的光滑场和闭合曲面求外向通量，选择题可考反向的影响。' },
      ] },
    ] },
    { title: '无穷级数', lessons: [
      { key: 'convergence', title: '选一个适合通项的敛散判据', goal: '会先查通项是否趋于零，再区分正项和交错情形。', points: [
        { key: 'positive', name: '正项级数的比较与比值判别', desc: '把通项和熟悉的几何级数或幂次型级数比较，也可检查相邻项之比的极限。', tier: 'must', families: ['positive_series'], types: ['choice_single', 'short_text'] },
        { key: 'alternating', name: '交错级数与绝对收敛', desc: '先看绝对值级数，再结合交错符号与单调性区分绝对收敛、条件收敛和发散。', tier: 'key', families: ['alternating_series'], types: ['choice_single', 'short_text'] },
      ] },
      { key: 'powers', title: '先求收敛域，再求和函数', goal: '能单独检查左右端点，并从等比级数出发求和函数。', points: [
        { key: 'interval', name: '幂级数的收敛半径和收敛域', desc: '用系数求收敛半径，有限半径的两个端点要分别代回级数判敛散。', tier: 'must', families: ['power_series_interval'] },
        { key: 'sum', name: '幂级数的和函数', desc: '在收敛区间内部可逐项求导或积分，再利用一个已知点确定积分常数。', tier: 'key', families: ['power_series_sum'] },
      ] },
      { key: 'taylor', title: '用展开式检验二阶方程的解', goal: '会从初值和方程算出低阶系数，并和初等函数的展开式对照。', points: [
        { key: 'taylor', name: '泰勒展开的系数', desc: '展开中心处的各阶导数除以对应阶乘给出系数，代入已知展开式时要追踪幂次。', tier: 'key', requireCheck: true, hint: '填空求 ln(1+2x) 的三次项系数。计算题改用指数与三角函数的乘积，求不同阶数的一项。单选考系数与导数的关系。' },
        { key: 'ode', name: '二阶常系数微分方程的解与展开', desc: '用方程和初值求解在展开中心的各阶导数，再把低阶系数与求出的解对照。', tier: 'low', families: ['second_order_ode'], hint: '以初值和级数系数为重点；选择和填空都考由二阶方程比较幂级数系数或求初值展开的低阶项。' },
      ] },
    ] },
  ],
  fixes: [
    { from: '，并写出该系数与 $f^{(4)}(0)$ 的关系', to: '', reason: '本题按单个系数判分，导数关系留在思路中。' },
    { from: '$x^4$ 项系数为 $-\\dfrac{1}{6}$，且 $f^{(4)}(0)=4!\\cdot\\left(-\\dfrac{1}{6}\\right)=-4$', to: '$-\\dfrac{1}{6}$', reason: '显示答案与输入框所求的量一致。' },
    { from: '当 $k>0$ 时为椭圆', to: '当 $k>0$ 时为长短半轴不等的椭圆', reason: '使单选的圆与椭圆选项互斥。' },
    { from: '截线是 $xy$ 平面内以原点为圆心', to: '截线是平面 $z=k$ 内以 $(0,0,k)$ 为圆心', reason: '各水平截面所在的平面随高度改变。' },
    { from: '截线为圆，半径随 $k$ 增大而增大', to: '正高度的截线是圆，半径随高度增大；零高度时只有顶点，负高度没有截线', reason: '给出全部高度的截面。' },
    { from: '处偏导数存在，但不一定连续', to: '处偏导数存在，但函数本身可能在该点不连续', reason: '明确讨论函数本身的连续性。' },
    { stem: '函数值增长最快的方向是', from: '$(1,2)$', to: '$(-1,2)$', reason: '原干扰项与梯度 (2,4) 同向，导致两个选项都对。' },
    { stem: '下的最小值时，下列哪个方程组', from: '下的最小值时，下列哪个方程组', to: '下的最小值时，固定写法 $L=f-\\lambda(x+y+z-1)$，下列哪个方程组', reason: '指定乘子的尺度，避免另一组方程经乘子换元也成立。' },
    { from: '用截面法计算三重积分', to: '选水平面 $z=t$ 作截面，用截面法计算三重积分', reason: '其他轴向的切片也合法，明确本题所用的切法。' },
    { stem: '叙述二元函数驻点判别法', from: '见解答', to: '在驻点附近二阶偏导连续时，判别式为正且横向二阶偏导为正时取极小，为负时取极大；判别式为负时是鞍点，为零时须另查高阶项或沿路径比较。', reason: '给出学生能直接对照的答案。' },
  ],
  mock: { minutes: 120, sections: [
    { title: '一、单项选择题', response: 'choice_single', count: 5, score: 3 },
    { title: '二、填空题', response: 'blank', count: 5, score: 3 },
    { title: '三、计算题', response: 'math_steps', count: 6, score: 10 },
    { title: '四、简答题', response: 'short_text', count: 1, score: 10 },
  ] },
}

export default course
