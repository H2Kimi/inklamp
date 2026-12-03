import type { CourseSpec } from '../spec.ts'

const course: CourseSpec = {
  id: 'physics-1',
  version: 1,
  prefix: 'ph1',
  name: '大学物理（上）',
  subject: 'math',
  check: 'physics',
  intro: '从小球的运动讲到线圈发电，练习选方向、画受力图和带单位计算。',
  note: '知识点和分层按常见考法估计，以你们的教材和老师为准。',
  guide: '先说清对象、参考系、正方向、理想化条件，需要的常量直接给出。热学以吸热、气体对外做功为正。单选尽量考概念；填空只求一个数，单位写在空后，plain 和 value 只填数值。数值题的 check 写 {kind:"value", f:"直接代入物理公式的 mathjs 算式"}。简答问判断依据，answer 用短句，solution 解释思路，rubric 写 2 至 4 条具体要点，共 10 分。所有题用和平的日常或实验场景。',
  chapters: [
    { title: '质点运动学', lessons: [
      { key: 'motion', title: '从位置读出速度和加速度', goal: '会区分位移与路程，并从位置随时间的变化读出方向和快慢。', points: [
        { key: 'kinematics', name: '质点运动方程与瞬时速度', desc: '位置对时间求导得到速度，再求一次得到加速度。分量的符号表示相对坐标轴的方向。', tier: 'must', families: ['particle_kinematics'] },
        { key: 'projectile', name: '平抛与斜抛运动', desc: '忽略空气阻力时，水平方向匀速、竖直方向匀变速；两个方向经历同一段时间。', tier: 'key', families: ['projectile_motion'] },
      ] },
    ] },
    { title: '牛顿定律', lessons: [
      { key: 'force', title: '给斜面上的物体画受力图', goal: '会沿斜面和垂直斜面分解力，先判断相对滑动方向再求摩擦力。', prereqs: ['motion'], points: [
        { key: 'incline', name: '斜面的摩擦力与加速度', desc: '单独选物体，画支持力、重力和摩擦力，沿两条坐标轴分别列方程。', tier: 'must', families: ['newton_incline'] },
      ] },
      { key: 'connected', title: '两物体共用一条轻绳', goal: '会找出绳长带来的约束，分别画图求加速度与张力。', points: [
        { key: 'tension', name: '轻绳连接体的受力分析', desc: '绳不可伸长时可用同一加速度大小，理想轻绳绕过光滑轻定滑轮时两侧张力相等。', tier: 'key', families: ['newton_connected'], types: ['choice_single', 'short_text'] },
      ] },
    ] },
    { title: '功和能', lessons: [
      { key: 'energy', title: '用功或能量联系两个位置', goal: '能判断哪些力做功，选择动能定理或机械能守恒求末状态。', prereqs: ['force'], points: [
        { key: 'work', name: '合外力的功与动能定理', desc: '每个力沿位移方向的分量决定它的功，把各力的功相加得到质点动能的变化。', tier: 'must', families: ['work_kinetic_energy'] },
        { key: 'conservation', name: '机械能守恒条件', desc: '选好物体系统和势能零点，核查能量是否在动能与势能之间转化。', tier: 'must', families: ['mechanical_energy'], types: ['blank', 'short_text'] },
      ] },
    ] },
    { title: '动量', lessons: [
      { key: 'momentum', title: '从力作用的时间看到碰撞前后', goal: '能分清冲量与功，并判断碰撞过程中哪些方向的动量守恒。', prereqs: ['force'], points: [
        { key: 'impulse', name: '冲量与动量定理', desc: '力随时间图线的有向面积是冲量，它等于物体末动量减初动量。', tier: 'key', families: ['impulse_momentum'] },
        { key: 'collision', name: '一维碰撞与动量守恒', desc: '系统在所考察方向上的合外冲量为零时，该方向总动量守恒。碰前碰后用同一正方向。', tier: 'must', families: ['collision_momentum'] },
      ] },
    ] },
    { title: '刚体转动', lessons: [
      { key: 'rotation', title: '选转轴，算转动惯量和力矩', goal: '会把转动惯量平移到指定轴，按力臂计算合力矩。', points: [
        { key: 'inertia', name: '转动惯量的平行轴定理', desc: '从质心轴平移到另一根平行轴，转动惯量增加质量乘以轴间距离的平方。', tier: 'key', families: ['parallel_axis'] },
        { key: 'torque', name: '刚体定轴转动定律', desc: '绕固定轴的合外力矩决定角加速度，各力矩的符号按同一转向约定。', tier: 'must', families: ['rotational_dynamics'] },
      ] },
      { key: 'spin', title: '转盘贴合以后转得多快', goal: '能对同一转轴比较初末角动量，判断转动动能是否损失。', points: [
        { key: 'angular', name: '角动量守恒', desc: '关于指定轴的外力矩为零时，系统在该轴上的总角动量保持不变。', tier: 'key', families: ['angular_momentum'] },
      ] },
    ] },
    { title: '振动', lessons: [
      { key: 'oscillation', title: '从初始状态写出振动方程', goal: '会用位移和速度的初值确定相位，再求指定位置的动能和势能。', points: [
        { key: 'phase', name: '简谐振动方程与初相', desc: '振幅给出离开平衡位置的最大距离，初位移和初速度方向共同确定初相。', tier: 'must', families: ['harmonic_motion'] },
        { key: 'spring', name: '弹簧振子的能量', desc: '在理想弹簧振子中，总能量由振幅决定，离平衡位置越远弹性势能越大。', tier: 'key', families: ['oscillation_energy'] },
      ] },
    ] },
    { title: '波动', lessons: [
      { key: 'wave', title: '沿传播方向读波形', goal: '会从行波方程分辨频率、波长和传播方向，能区别波速与质点速度。', prereqs: ['oscillation'], points: [
        { key: 'wave', name: '机械波的波动方程与波速', desc: '固定位置观察振动，固定时刻观察波形；看等相位点的运动判断传播方向。', tier: 'must', families: ['mechanical_wave'], hint: '单选用文字描述绳上一个作横向振动的质点，辨析传播速度与质点振动速度；填空用波速和波长求频率。不得引用未提供的图。' },
      ] },
      { key: 'interference', title: '两列波相遇后哪里振动最强', goal: '能把波程差换成相位差，解释加强、减弱与驻波的波节。', points: [
        { key: 'superposition', name: '相干叠加与驻波', desc: '相干波的相位差决定叠加强弱；等幅同频的反向行波能形成固定的波节和波腹。', tier: 'key', types: ['choice_single', 'blank', 'short_text'], hint: '区分相干条件、同相波源的波程差与驻波波节间距。题干说明波源初相和振幅条件。' },
      ] },
    ] },
    { title: '热学', lessons: [
      { key: 'gas', title: '用状态量描述一团气体', goal: '会换算热力学温度并联系气体压强、体积、物质的量。', points: [
        { key: 'state', name: '理想气体状态方程', desc: '压强用绝对压强，温度用开尔文，选用与气体常量相容的单位。', tier: 'must', families: ['ideal_gas'] },
        { key: 'molecular', name: '分子平动能与温度', desc: '理想气体分子的平均平动动能由温度决定，分子质量还会影响方均根速率。', tier: 'low', hint: '填写空的单位放在题干。计算可问同一温度的速率比或给定温度比的能量比。' },
      ] },
      { key: 'heat', title: '在气体过程中追踪功和热', goal: '会从过程条件判断功、热和内能变化，能用热源温度算效率上限。', points: [
        { key: 'process', name: '热力学第一定律与气体过程', desc: '约定吸热和气体对外做功为正，内能变化等于吸热减去对外做功。', tier: 'must', families: ['thermodynamic_process'], types: ['blank', 'short_text'] },
        { key: 'engine', name: '卡诺循环与热机效率', desc: '可逆卡诺热机的效率由两个热源的绝对温度决定，净功等于一个循环的净吸热。', tier: 'key', families: ['carnot_efficiency'] },
      ] },
    ] },
    { title: '静电场', lessons: [
      { key: 'electric', title: '求电场，先看电荷怎么分布', goal: '能分别叠加场强与电势，并为有对称性的分布选高斯面。', points: [
        { key: 'charge', name: '点电荷的场强与电势叠加', desc: '各电荷的场强按向量相加，电势在同一零点约定下按带符号的数相加。', tier: 'must', families: ['point_charge_field'] },
        { key: 'flux', name: '高斯定理与对称电场', desc: '闭合面的电通量由面内净电荷决定，利用对称性才能把通量化为场强乘面积。', tier: 'must', families: ['gauss_field'], types: ['choice_single', 'short_text'] },
      ] },
      { key: 'capacitance', title: '给电容器充电和储能', goal: '会区分接电源与断电后的不变量，能化简串并联组合。', points: [
        { key: 'plate', name: '平行板电容器与储能', desc: '板间距、正对面积与介质决定电容，能量还取决于电压或所带电荷。', tier: 'key', families: ['plate_capacitor'] },
        { key: 'network', name: '电容器串并联', desc: '并联支路电压相同，初始不带电的电容器串联充电时各自带电量的大小相同。', tier: 'low', families: ['capacitor_network'] },
      ] },
    ] },
    { title: '稳恒磁场', lessons: [
      { key: 'magnetic', title: '从电流的分布求磁场', goal: '能根据电流分布的对称性选方法，并用右手判断场的方向。', points: [
        { key: 'biot', name: '毕奥–萨伐尔定律', desc: '先确定电流元在场点产生磁场的方向，再按电流的几何分布叠加。', tier: 'key', families: ['biot_savart'] },
        { key: 'ampere', name: '安培环路定理', desc: '用右手规定环路方向与穿过的正电流方向；场有足够对称性时可由环量求场强。', tier: 'must', families: ['ampere_field'] },
      ] },
      { key: 'orbit', title: '观察磁场中的带电粒子', goal: '能在速度垂直于匀强磁场时算出圆轨道的半径和周期。', points: [
        { key: 'lorentz', name: '洛伦兹力与回旋运动', desc: '磁力总与速度垂直；垂直入射时它提供向心力，改变运动方向而不改变速率。', tier: 'key', families: ['lorentz_orbit'] },
      ] },
    ] },
    { title: '电磁感应', lessons: [
      { key: 'induction', title: '从磁通量的变化求电动势', goal: '能区分导体运动与磁场变化两种情形，并用楞次定律判定感应方向。', prereqs: ['magnetic'], points: [
        { key: 'motional', name: '导体棒的动生电动势', desc: '导体在磁场中运动时，沿棒方向的磁力分量推动电荷分离。', tier: 'must', families: ['motional_emf'] },
        { key: 'induced', name: '感生电动势与楞次定律', desc: '先选回路绕行方向及配对法向，再用磁通链的变化率求感应电动势。', tier: 'must', families: ['induced_emf'] },
      ] },
    ] },
  ],
  rejects: [
    { text: '则初相 $\\varphi=$ ____', reason: '题目要求两位小数，标准答案却只接受精确的弧度式。' },
    { text: '波峰在 x = 2 m 处', reason: '题干引用了不存在的图，而且波形斜率为负、质点向上运动，应向右传播。' },
  ],
  fixes: [
    { from: '静摩擦因数足够大', to: '静摩擦因数大于该斜面倾角的正切', reason: '排除恰好达到最大静摩擦力的临界状态。' },
    { from: '若只考虑一个作用在环上的力', to: '若只考虑一个在圆环平面内、作用于环上一点的力', reason: '限定共面后，力矩矢量与转轴平行。' },
    { from: '则弦线上可能存在的最大波长', to: '则这列驻波对应的波长', reason: '相邻波节给出当前频率的波长。' },
    { from: '若保持波源频率和弦线张力不变，仅将弦线长度增加', to: '改用一根更长、线密度相同的均匀弦，保持张力和波源频率不变，调到再次形成稳定驻波', reason: '换长弦后须能形成驻波，且波速不变。' },
    { from: '因此，只要波源频率和张力不变', to: '因此，在两根弦线密度相同时，只要波源频率和张力不变', reason: '说明波速不变的条件。' },
    { from: '随后保持体积不变，让气体缓慢放热降温', to: '随后移去绝热材料，固定活塞，让气体向低温热源缓慢放热', reason: '第二段需要传热通道。' },
    { from: '高斯定理适用于闭合曲面，电通量定义为穿过闭合曲面的通量', to: '开曲面也有电通量；要用高斯定理把总通量和净电荷联系起来，积分面须闭合', reason: '区分电通量的定义与高斯定理的条件。' },
    { from: '速度方向与棒垂直，且与磁场方向垂直', to: '棒的方向、速度方向与磁场方向两两垂直', reason: '明确棒与速度叉乘磁场所得方向平行。' },
    { from: '一个密闭的薄壁金属罐内装有理想气体，罐子放在实验台上。若用手缓慢加热罐子，使罐内气体的热力学温度升高到原来的 2 倍，同时由于罐壁受热膨胀，罐的容积增大到原来的 1.1 倍。忽略罐壁材料本身占据的体积变化对气体空间的影响，则罐内气体压强变为原来的', to: '带活塞的气缸内封有一定量的理想气体。缓慢加热并移动活塞，使气体的绝对温度升到原来的 2 倍、体积增至原来的 1.1 倍。气体压强变为原来的', reason: '改用能实现给定温度比和体积比的活塞装置。' },
  ],
  mock: { minutes: 120, sections: [
    { title: '一、单项选择题', response: 'choice_single', count: 5, score: 3 },
    { title: '二、填空题', response: 'blank', count: 5, score: 3 },
    { title: '三、计算题', response: 'math_steps', count: 6, score: 10 },
    { title: '四、简答题', response: 'short_text', count: 1, score: 10 },
  ] },
}

export default course
