/**
 * 练习和错题本共用的文字与小换算：把握、错因、阶段、记忆状态、预计分、出处、时间、答案转公式。
 * 纯函数（web/tests/learn.test.ts 测），只能有类型导入或带 .ts 后缀的相对导入。
 */
import type { AnswerSpec, Confidence, ErrorCause, FollowUp, MasteryPhase, MistakeItem, MistakeStatus, Tier } from '../../api'
import { formatDateTime } from '../../lib/date.ts'
import type { Status } from '../ui/widgets'

export const CONFIDENCE: readonly [Confidence, string][] = [
  ['sure', '很有把握'],
  ['maybe', '有点把握'],
  ['guess', '蒙的'],
]
export const CONF_LABEL = Object.fromEntries(CONFIDENCE) as Record<Confidence, string>

export const CAUSES: readonly [ErrorCause, string][] = [
  ['calc_slip', '计算失误'],
  ['method_wrong', '方法不对'],
  ['concept_confusion', '概念混淆'],
  ['memory_gap', '公式没记住'],
  ['step_missing', '漏了步骤'],
  ['misunderstanding', '看错题意'],
  ['transfer_fail', '换个样子就不会'],
]
export const CAUSE_LABEL = Object.fromEntries(CAUSES) as Record<ErrorCause, string>

/** 「错在哪？」里的「完全不会」：不对应任何错因（不选错因记下） */
export const NO_IDEA = '完全不会'

export const PHASE_LABEL: Record<MasteryPhase, string> = {
  unseen: '未开始',
  pretested: '试做过',
  learning: '学习中',
  review: '复习中',
  parked: '暂停到明天',
  dropped: '已放弃',
}

/** 列表里的状态点 */
export function phaseStatus(p: MasteryPhase | undefined): Status {
  if (p === 'review') return 'done'
  if (p === 'learning' || p === 'pretested') return 'doing'
  if (p === 'parked') return 'stuck'
  return 'todo'
}

export const TIER_GROUPS: readonly [Tier, string][] = [
  ['must', '必考'],
  ['key', '重点'],
  ['low', '低频'],
  ['none', '不考'],
]

/** 作答记录里谁判的对错（程序判的不写；课堂上老师判的、拍照判的、模拟卷 AI 判的写「AI 判」） */
export const GRADER_LABEL: Record<string, string> = { self: '自评', cas: '', exact: '', llm: 'AI 判' }

/* ---------------------- 记忆状态、预计分（给学生看的说法） ---------------------- */

/** 还没学 / 记得牢 / 快忘了（后端 learner.memoryStatus；旧接口没给时按阶段和考试时记得的概率兜底） */
export type MemoryStatus = 'unlearned' | 'solid' | 'fading'

export const MEMORY_TEXT: Record<MemoryStatus, string> = { unlearned: '还没学', solid: '记得牢', fading: '快忘了' }

/**
 * 记忆状态：有后端给的 memory 就用它；没有时（预计分接口的考点列表）按阶段兜底：
 * 没开始、试做没做出来、放弃了 → 还没学；复习中且考试时还记得 ≥ 70% → 记得牢；其余学过的 → 快忘了。
 */
export function memoryOf(x: { memory?: MemoryStatus; phase?: MasteryPhase; pAtExam?: number }): MemoryStatus {
  if (x.memory) return x.memory
  const ph = x.phase
  if (!ph || ph === 'unseen' || ph === 'pretested' || ph === 'dropped') return 'unlearned'
  if (ph === 'review' && (x.pAtExam ?? 0) >= 0.7) return 'solid'
  return 'fading'
}

/** 阶段之外的补充：暂停到明天 / 先放下（只在这两种时有） */
export function pauseText(phase: MasteryPhase | undefined): string | null {
  if (phase === 'parked') return '明天再练'
  if (phase === 'dropped') return '先放下了'
  return null
}

/** 及格线（卷面总分 × 0.6，取整） */
export const passLine = (total: number) => Math.round(total * 0.6)

/** 预计分取整：13.3 → 13 */
export const roundScore = (n: number) => Math.max(0, Math.round(n))

/** 「照现在的进度，考试大约 13 分」 */
export const scoreSentence = (expected: number) => `照现在的进度，考试大约 ${roundScore(expected)} 分`

/**
 * 作答后预计分的变化（取整后的分）：做错不显示加分（做错不该让分上涨；后端答错已经不涨，这里再兜一层）；
 * 变化不到 1 分不显示。返回 null = 不显示
 */
export function scoreDelta(now: number, before: number | undefined, correct: boolean): string | null {
  if (before === undefined) return null
  const d = roundScore(now) - roundScore(before)
  if (d === 0) return null
  if (d > 0 && !correct) return null
  return d > 0 ? `+${d} 分` : `−${-d} 分`
}

/* ---------------------- 时间 ---------------------- */

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 作答时间、错题时间：「今天 00:27」「昨天 21:14」「12月1日 20:17」（只写「00:27」像用时） */
export function whenText(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  if (diff === 0) return `今天 ${hm}`
  if (diff === 1) return `昨天 ${hm}`
  return formatDateTime(iso, now)
}

/** 「2024-2025」→「2024–2025」 */
export const yearText = (y?: string | null) => (y ? y.replace(/(\d{4})\s*-\s*(\d{4})/, '$1–$2') : '')

/** 往年题出处：「2025–2026 1-B · 计算题第 1 题」（short 时去掉大题序号「三、」） */
export function srcLabel(q: { year?: string | null; code?: string | null; section?: string; no?: number }, short = true): string {
  // 不在「2025–2026 1-B」「第 1 题」中间断行
  const paper = [yearText(q.year), q.code].filter(Boolean).join('\u00a0')
  const sec = short ? (q.section ?? '').replace(/^[一二三四五六七八九十]+\s*[、.．]\s*/, '') : (q.section ?? '')
  const at = sec || q.no ? `${sec}${q.no ? `第\u00a0${q.no}\u00a0题` : ''}` : ''
  return [paper, at].filter(Boolean).join(' · ')
}

export const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10))

/** 0.336 → 「34%」 */
export const pct = (p: number) => `${Math.round(p * 100)}%`

/* ---------------------- 答案 → 公式（给 <Rich> 用） ---------------------- */

/** 「-3/2」→「-\frac{3}{2}」 */
const fracTex = (s: string) => s.replace(/(\d+)\s*\/\s*(\d+)/g, '\\frac{$1}{$2}')

const cellsOf = (row: string) =>
  row
    .split(/[,，\s]+/)
    .map((c) => c.trim())
    .filter(Boolean)

/** 学生按「每行用分号」写的矩阵 → pmatrix；读不出来返回 null */
export function plainMatrixTex(s: string): string | null {
  const t = s
    .replace(/^\s*[A-Za-z]\s*=\s*/, '')
    // [[1,2],[3,4]] / (1,2),(3,4) 这种按括号分行的写法
    .replace(/[\])）]\s*[,，]\s*[[(（]/g, ';')
    .replace(/[[\]()（）]/g, ' ')
    .trim()
  if (!t) return null
  const rows = t
    .split(/[;；\n]+/)
    .map(cellsOf)
    .filter((r) => r.length > 0)
  if (rows.length === 0) return null
  if (rows.some((r) => r.some((c) => !/^[+-]?\d+(?:\.\d+)?(?:\/\d+)?$/.test(c)))) return null
  return `\\begin{pmatrix}${rows.map((r) => r.map(fracTex).join('&')).join('\\\\')}\\end{pmatrix}`
}

/** 「α1,α2；α3=-2α1+α2」或「a1, a2; a3 = …」→ 一段带公式的文字 */
export function relationsRich(s: string): string {
  return s
    .split(/([；;，\n])/)
    .map((part) => {
      if (/^[；;，\n]$/.test(part)) return part === '\n' ? '；' : part === ';' ? '；' : part
      const t = part.trim()
      if (!t) return ''
      const tex = fracTex(t)
        .replace(/(?:\\alpha|alpha|α|ɑ|(?<![A-Za-z\\])a)\s*_?\s*\{?\s*(\d+)\s*\}?/g, '\\alpha_{$1}')
        .replace(/\s+/g, ' ')
      return `$${tex}$`
    })
    .join('')
}

/** 标准答案 → 一段带公式的文字 */
export function answerRich(spec: AnswerSpec, prefix?: string): string {
  const lhs = prefix ? `${prefix}=` : ''
  switch (spec.type) {
    case 'scalar':
      return `$${lhs}${fracTex(String(spec.value))}$`
    case 'matrix':
      return `$${lhs}\\begin{pmatrix}${spec.rows.map((r) => r.map((x) => fracTex(String(x))).join('&')).join('\\\\')}\\end{pmatrix}$`
    case 'vector_set':
      return spec.vectors.map((v) => `$\\begin{pmatrix}${v.map((x) => fracTex(String(x))).join('\\\\')}\\end{pmatrix}$`).join('，')
    case 'choice':
      return spec.keys.join('、')
    case 'text':
      return spec.value
    case 'independent_set':
      return spec.value ? relationsRich(spec.value) : '任意一组正确的极大无关组'
  }
}

/** 学生的输入（或核算读到的规范写法）按答案类型显示 */
export function inputRich(type: AnswerSpec['type'], s: string, prefix?: string): string | null {
  const t = s.trim()
  if (!t) return null
  if (type === 'matrix') {
    const m = plainMatrixTex(t)
    return m ? `$${prefix ? `${prefix}=` : ''}${m}$` : null
  }
  if (type === 'scalar') return /^[+-]?\d+(?:\.\d+)?(?:\/\d+)?$/.test(t) ? `$${fracTex(t)}$` : null
  if (type === 'independent_set') return /α|alpha|a\s*_?\{?\d/.test(t) ? relationsRich(t) : null
  return null
}

/** 答案是文字的母题：按母题给写法（M2-I、M2-K 新增的那些；不认识的退回按类型给） */
const FAMILY_HINT: Record<string, { placeholder: string; rule: string }> = {
  derivative: { placeholder: '例：2x*e^x + x^2*e^x', rule: '只填结果；乘号可以省，e^x、sin(2x)、ln(x)、sqrt(x) 都能认' },
  indefinite_integral: { placeholder: '例：x*ln(x) - x + C', rule: '写原函数，带不带 +C 都行' },
  definite_integral: { placeholder: '例：pi/4 - 1/2', rule: '填一个值，可以带 pi、e、ln2、sqrt(2)' },
  limit: { placeholder: '例：e^4', rule: '填极限值，可以带 pi、e' },
  first_order_ode: { placeholder: '例：y = C*e^(2x) - 1/2', rule: '写 y = …；通解里的任意常数写 C' },
  linear_system: { placeholder: '例：x = (1, 0, 2) + c(-1, 1, 0)', rule: '无解写「无解」；有无穷多解写特解加基础解系' },
  eigenpairs: { placeholder: '例：λ=1: (1, 1, 0); λ=2: (0, 1, 1)', rule: '每个特征值写一组，冒号后是对应的特征向量' },
  vector_dependence: { placeholder: '例：线性相关', rule: '填「线性相关」或「线性无关」' },
  discrete_distribution: { placeholder: '例：P(X=0)=1/4, P(X=1)=1/2, P(X=2)=1/4; E(X)=1; D(X)=1/2', rule: '分布列、期望、方差用分号隔开' },
  poisson_distribution: { placeholder: '例：2e^(-2)', rule: '结果里保留 e' },
  // 高数（下）（M2-P）
  partial_derivative: { placeholder: '例：f_x = 2x*y; f_y = x^2', rule: '按题目的顺序写，各项用分号隔开' },
  total_differential: { placeholder: '例：dz = 2x dx + 3y^2 dy', rule: '写成 dz = … dx + … dy' },
  gradient: { placeholder: '例：(2, -1, 4)', rule: '写成向量，用括号括起来' },
  directional_derivative: { placeholder: '例：3/5', rule: '填一个值，可以带 sqrt(2)' },
  double_integral: { placeholder: '例：7/6', rule: '填一个值，可以带 pi、e、ln2' },
  positive_series: { placeholder: '例：收敛', rule: '填「收敛」或「发散」' },
  alternating_series: { placeholder: '例：条件收敛', rule: '填「绝对收敛」「条件收敛」或「发散」' },
  power_series_interval: { placeholder: '例：R = 2; [-2, 2)', rule: '先写半径，再写区间或不等式' },
  power_series_sum: { placeholder: '例：1/(1-x)^2', rule: '写成关于 x 的式子' },
  lagrange_extrema: { placeholder: '例：(1, 2): 5; (-1, -2): -5', rule: '每个点和它的值都要填，用分号隔开' },
  second_order_ode: { placeholder: '例：y = C1*e^x + C2*e^(2x)', rule: '通解写两个任意常数 C1、C2' },
  // 经济学原理（M3-I）
  econ_point_elasticity: { placeholder: '例：-2/3；缺乏弹性', rule: '先写弹性，再按绝对值选富有、单位或缺乏弹性' },
  econ_arc_elasticity: { placeholder: '例：150%；富有弹性', rule: '价格和数量都用两点平均值作分母，再填弹性和类型' },
  econ_income_elasticity: { placeholder: '例：-2；低档品', rule: '填带符号的收入弹性，再写必需品、奢侈品或低档品' },
  econ_cross_elasticity: { placeholder: '例：-3；互补品', rule: '填带符号的交叉弹性，再写替代品或互补品' },
  econ_market_equilibrium: { placeholder: '例：P=17；Q=44', rule: '先填均衡价格，再填成交数量' },
  econ_unit_tax: { placeholder: '例：32；18；12；4；10', rule: '依次填买方价、卖方价、交易量、买方每件税负、卖方每件税负' },
  econ_surplus: { placeholder: '例：121.5；162', rule: '先填消费者剩余，再填生产者剩余' },
  econ_mrs: { placeholder: '例：3/8', rule: '填多获得一单位 x 愿意放弃多少 y，取正值' },
  econ_cobb_demand: { placeholder: '例：x=2M/(3Px)；y=M/(3Py)', rule: '写两条需求函数，分母含价格和系数时一起加括号' },
  econ_cobb_bundle: { placeholder: '例：2；6；2592', rule: '依次填 x、y 的购买量和代回原函数得到的总效用' },
  econ_complements: { placeholder: '例：40；16；8', rule: '按固定比例配套购买，依次填 x、y 和总效用' },
  econ_substitutes: { placeholder: '例：0；18；72', rule: '填 x、y 和总效用，每元效用相同时按题意取 x 最多的一组' },
  econ_price_effects: { placeholder: '例：54；18；36', rule: '依次填总效应、替代效应和收入效应，减少写负数' },
  econ_short_run_product: { placeholder: '例：48L-4L^2；96L-12L^2；864；144；144；[6,8]', rule: '先写 AP、MP 的函数，再写指定投入下的 TP、AP、MP，最后填合理区间的两端' },
  econ_returns: { placeholder: '例：2；递增；不变；不变', rule: '先填齐次次数，再分别写规模报酬、劳动边际报酬和资本边际报酬的变化' },
  econ_output_max: { placeholder: '例：6；24；36；K=4L', rule: '依次填劳动量、资本量、最大产量和扩展线' },
  econ_cost_min: { placeholder: '例：24；6；204；K=L/4', rule: '依次填劳动量、资本量、最小成本和扩展线' },
  econ_product_cost: { placeholder: '例：4Q^2/7；20+4Q^2/7；20/Q+4Q/7；8Q/7', rule: '先用产量表示劳动投入，再依次写 TVC、TC、AC 和 MC' },
  econ_short_run_cost: { placeholder: '例：2Q^3-8Q^2+18Q；2Q^2-8Q+18；2Q^2-8Q+18+576/Q；6Q^2-16Q+18；2；10；6；138', rule: '先写 TVC、AVC、AC、MC，再分别填 AVC 和 AC 最低点的产量与成本值' },
  econ_competitive_firm: { placeholder: '例：5；3；46', rule: '依次填短期产量、短期利润和长期均衡价格，亏损写负数' },
  econ_monopoly: { placeholder: '例：2；31；28', rule: '依次填最优产量、对应需求价格和扣除成本后的利润' },
  econ_price_discrimination: { placeholder: '例：4；4；25；17；86', rule: '先填两个市场的销量，再填各自价格和总利润' },
  econ_cournot: { placeholder: '例：4；4；6；16；16', rule: '先填两厂商产量和市场价格，再按厂商顺序填利润' },
  econ_quasilinear_demand: { placeholder: '例：16/Px^2；M-16/Px；8', rule: '写两种商品的需求函数，再填给定价格下 x 的消费者剩余' },
  econ_productivity_cost: { placeholder: '例：4+48L-2L^2；4+96L-6L^2；48/(4+48L-2L^2)；48/(4+96L-6L^2)；3504', rule: '用 L 写 AP、MP、AVC、MC，最后填 AVC 最低时的总产量' },
  // 计算机与会计的步骤题（M3-E）
  subnet_address: { placeholder: '例：192.168.182.0；192.168.182.31；30', rule: '依次填网络地址、广播地址和可用主机数，用分号隔开' },
  subnet_allocation: { placeholder: '例：甲=10.23.44.0/23；乙=10.23.46.0/24；丙=10.23.40.0/22', rule: '每组写网络地址和前缀，块要尽量小，彼此不能重叠' },
  cidr_aggregation: { placeholder: '例：192.168.240.192/26', rule: '写一个恰好覆盖所给各网段的网络地址和前缀' },
  radix_conversion: { placeholder: '例：7e', rule: '按题目指定的进制填整数，十六进制字母大小写均可' },
  signed_encoding: { placeholder: '例：11011101；10100010；10100011', rule: '依次填原码、反码、补码，每项写满指定位数' },
  truth_table: { placeholder: '例：1 1 0 0 1 1 0 1', rule: '按 ABC 从 000 到 111 的顺序填八个输出值' },
  logic_simplification: { placeholder: '例：F = A + !B', rule: '相邻表示与，加号表示或，取反可写 `!B` 或 `B\'`' },
  page_fifo: { placeholder: '例：7；7/15', rule: '先填缺页次数，再填缺页率，首次装入也算缺页' },
  page_lru: { placeholder: '例：5；41.67%', rule: '先填缺页次数，再填分数或百分数表示的缺页率' },
  page_opt: { placeholder: '例：6；6/13', rule: '填缺页次数和缺页率，也可在第三项列出缺页的访问序号' },
  schedule_fcfs: { placeholder: '例：6.50；3.42', rule: '先填平均周转时间，再填平均带权周转时间，可保留两位小数' },
  schedule_sjf: { placeholder: '例：26/5；73/30', rule: '两种平均时间用分号隔开，也可写分数' },
  schedule_priority: { placeholder: '例：8；35/16', rule: '先填平均周转时间，再填各进程带权周转时间的平均值' },
  schedule_rr: { placeholder: '例：11/2；3/2', rule: '按题目的片尾入队规则排出完成时刻，再填两种平均时间' },
  banker_sequence: { placeholder: '例：P2 → P1 → P3 → P4', rule: '写全进程号，每一步的可用资源都要够下一个进程完成' },
  sort_bubble: { placeholder: '例：2 13 19 6 20 26 29 30', rule: '从左往右冒泡，到题目指定的一趟就停，填整行' },
  sort_selection: { placeholder: '例：6 23 18 11 26 16', rule: '每趟选未排区最小值交换到区首，填指定趟结束的整行' },
  sort_insertion: { placeholder: '例：10 16 17 19 21 12 15 24', rule: '插入第二项算第一趟，填指定趟结束的整行' },
  sort_quick_partition: { placeholder: '例：21 14 2 25 8 26 29 28', rule: '按题干的末项枢轴交换法划分一次，填此时的整行' },
  sort_shell: { placeholder: '例：3 8 18 15 22 29', rule: '按给定间隔排好每一组，再按原位置从左到右填整行' },
  binary_search_comparisons: { placeholder: '例：4', rule: '每访问一个中间元素算一次，填总次数' },
  hash_linear_probe: { placeholder: '例：6,0,3,2,4,5；11/6', rule: '先按插入顺序填各键槽号，再按题目指定的成功或失败查找填平均长度' },
  dijkstra_trace: { placeholder: '例：A→B→E；A=0,2,∞,5,∞；B=0,2,4,5,10；C=0,2,4,5,10；D=0,2,4,5,10；E=0,2,4,5,10', rule: '先写一条最短路径，再按选点写各轮更新后的五个距离，无穷大可写 `inf`' },
  mst_prim: { placeholder: '例：20', rule: '填总权值，还可以在分号后列出所选的四条边' },
  mst_kruskal: { placeholder: '例：权值=13；边=AB,AC,BE,BD', rule: '只填总权值也可以，列边时任一棵同权最小生成树都算对' },
  tree_traversal: { placeholder: '例：G C A D E F H', rule: '按题目要求的遍历次序写结点，字母可以连写' },
  attribute_closure: { placeholder: '例：{E,B}', rule: '填闭包中的全部属性，字母可以换序' },
  candidate_keys: { placeholder: '例：BA；DA', rule: '写全所有最小的码，每个码的属性连写，各码之间用分号' },
  normal_form: { placeholder: '例：第一范式', rule: '填满足的最高一级，可写 1NF、2NF、3NF 或 BCNF' },
  journal_entry: { placeholder: '例：借：银行存款 2670；贷：短期借款 2670', rule: '每项写借贷方向、科目和金额，用换行或分号隔开，同侧科目可换序' },
  depreciation_straight_line: { placeholder: '例：35106.00', rule: '填题目指定年度的折旧额，以元计，四舍五入到分' },
  depreciation_double_declining: { placeholder: '例：8880.80 元', rule: '按年初净值计提，题设规定最后两年平均摊销' },
  depreciation_years_sum: { placeholder: '例：2338.04', rule: '用当年尚可使用年数作分子，填该年折旧额' },
}

/** 大学物理（M2-Q）：答案是数值加单位 */
const PHYSICS_FAMILIES = new Set([
  'particle_kinematics', 'projectile_motion', 'newton_incline', 'newton_connected', 'work_kinetic_energy', 'mechanical_energy',
  'impulse_momentum', 'collision_momentum', 'parallel_axis', 'rotational_dynamics', 'angular_momentum', 'harmonic_motion',
  'oscillation_energy', 'mechanical_wave', 'ideal_gas', 'thermodynamic_process', 'carnot_efficiency', 'point_charge_field',
  'gauss_field', 'plate_capacitor', 'capacitor_network', 'biot_savart', 'ampere_field', 'lorentz_orbit', 'motional_emf', 'induced_emf',
])
const PHYSICS_HINT = { placeholder: '例：1.76 V; 220 mA', rule: '按题目的顺序填数值和单位，各项用分号隔开' }
const PROBABILITY_HINT = { placeholder: '例：3/8', rule: '填概率，分数、小数、百分数都行' }

/** 各类答案的写法：输入框里的例子 + 一句规则（课堂检查题也用；练习页的矩阵用格子输入，规则见 MATRIX_CELL_RULE） */
export function inputHint(type: AnswerSpec['type'], family?: string): { placeholder: string; rule: string } {
  if (type === 'text' && family) {
    if (FAMILY_HINT[family]) return FAMILY_HINT[family]
    if (PHYSICS_FAMILIES.has(family)) return PHYSICS_HINT
    if (/probability|bayes|binomial/.test(family)) return PROBABILITY_HINT
  }
  switch (type) {
    case 'matrix':
      return { placeholder: '例：1, 2; 3, 4; 5, 6', rule: '每行用分号隔开，同一行的数用逗号或空格隔开，分数写 3/2' }
    case 'scalar':
      return { placeholder: '例：-282', rule: '填一个数，分数写 3/2' }
    case 'independent_set':
      return { placeholder: '例：a1, a2; a3 = -a1 + 2a2, a4 = a1 - a2', rule: '先写极大无关组，分号后写其余向量的表示，α 可以写成 a' }
    case 'vector_set':
      return { placeholder: '例：(1, 0, 2), (0, 1, -1)', rule: '每个向量用括号括起来' }
    case 'choice':
      return { placeholder: '例：A', rule: '写选项字母' }
    default:
      return { placeholder: '', rule: '' }
  }
}

/** 矩阵格子输入的规则 */
export const MATRIX_CELL_RULE = '每格填一个数，分数写 3/2'

/** 变式题里要填的未知量（矩阵方程是 X） */
export const answerPrefix = (family: string | undefined) => (family === 'matrix_equation' ? 'X' : undefined)

/* ---------------------- 作答之后、错题本 ---------------------- */

export function followUpText(f: FollowUp): string {
  if (f.kind === 'retest_today') return f.at ? `${whenText(f.at)} 以后再测一次` : '今天晚些再测一次'
  if (f.kind === 'park') return '今天错了两次，这个考点先暂停到明天'
  return '先检查前置知识'
}

export const STATUS_LABEL: Record<MistakeStatus, string> = { pending: '待复测', stuck: '顽固点', fixed: '已纠正' }

/** 出处：「2024–2025 1-B」或「换数字的同类题 · 矩阵方程」 */
/** 矩阵格子 → 核对用的写法「1, 2; 3, 4」（空格子写 ?，核对会说看不懂） */
export function cellsToInput(cells: string[][]): string {
  return cells.map((r) => r.map((c) => c.trim() || '?').join(', ')).join('; ')
}

/** rows × cols 的空格子 */
export const emptyCells = (rows: number, cols: number) => Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''))

/** 格子都填了 */
export const cellsFilled = (cells: string[][]) => cells.every((r) => r.every((c) => c.trim() !== ''))

export function mistakeSrc(m: MistakeItem, familyLabel?: (f: string) => string | undefined): string {
  if (m.variant) {
    const l = familyLabel?.(m.variant.family)
    return `换数字的同类题${l ? ` · ${l}` : ''}`
  }
  return [yearText(m.year), m.code].filter(Boolean).join(' ') || '往年题'
}
