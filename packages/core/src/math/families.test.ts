import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VARIANT_FAMILIES, familiesIn, variantFamily } from './families.ts'

test('母题清单：各母题都有名字、关键词，生成函数同一 seed 结果相同', () => {
  assert.deepEqual(
    VARIANT_FAMILIES.map((f) => f.family),
    [
      'matrix_equation', 'max_independent_set', 'cofactor_combination',
      'determinant', 'inverse_matrix', 'matrix_rank', 'linear_system', 'eigenpairs', 'vector_dependence',
      'classical_probability', 'conditional_probability', 'total_probability', 'bayes', 'discrete_distribution',
      'binomial_distribution', 'poisson_distribution',
      'derivative', 'indefinite_integral', 'definite_integral', 'limit', 'first_order_ode',
      'partial_derivative', 'total_differential', 'gradient', 'directional_derivative', 'double_integral',
      'positive_series', 'alternating_series', 'power_series_interval', 'power_series_sum', 'lagrange_extrema', 'second_order_ode',
      'particle_kinematics', 'projectile_motion', 'newton_incline', 'newton_connected', 'work_kinetic_energy', 'mechanical_energy',
      'impulse_momentum', 'collision_momentum', 'parallel_axis', 'rotational_dynamics', 'angular_momentum', 'harmonic_motion',
      'oscillation_energy', 'mechanical_wave', 'ideal_gas', 'thermodynamic_process', 'carnot_efficiency', 'point_charge_field',
      'gauss_field', 'plate_capacitor', 'capacitor_network', 'biot_savart', 'ampere_field', 'lorentz_orbit', 'motional_emf', 'induced_emf',
      'subnet_address', 'subnet_allocation', 'cidr_aggregation', 'radix_conversion', 'signed_encoding', 'truth_table', 'logic_simplification',
      'page_fifo', 'page_lru', 'page_opt', 'schedule_fcfs', 'schedule_sjf', 'schedule_priority', 'schedule_rr', 'banker_sequence',
      'sort_bubble', 'sort_selection', 'sort_insertion', 'sort_quick_partition', 'sort_shell', 'binary_search_comparisons',
      'hash_linear_probe', 'dijkstra_trace', 'mst_prim', 'mst_kruskal', 'tree_traversal', 'attribute_closure', 'candidate_keys', 'normal_form',
      'journal_entry', 'depreciation_straight_line', 'depreciation_double_declining', 'depreciation_years_sum',
      'econ_point_elasticity', 'econ_arc_elasticity', 'econ_income_elasticity', 'econ_cross_elasticity',
      'econ_market_equilibrium', 'econ_unit_tax', 'econ_surplus', 'econ_mrs', 'econ_cobb_demand', 'econ_cobb_bundle',
      'econ_complements', 'econ_substitutes', 'econ_price_effects', 'econ_short_run_product', 'econ_returns',
      'econ_output_max', 'econ_cost_min', 'econ_product_cost', 'econ_short_run_cost', 'econ_competitive_firm',
      'econ_monopoly', 'econ_price_discrimination', 'econ_cournot',
      'econ_quasilinear_demand', 'econ_productivity_cost',
    ],
  )
  for (const f of VARIANT_FAMILIES) {
    assert.ok(f.label.length > 0)
    assert.ok(f.keywords.length > 0)
    for (const re of f.keywords) assert.ok(!re.global && !re.sticky, `${f.family} 的关键词不能带 g/y 标志`)
    assert.equal(f.make(7).stem, f.make(7).stem)
    assert.equal(f.make(7).params.family, f.family)
    assert.ok(familiesIn(f.label).includes(f.family), f.label)
    assert.ok(familiesIn(f.make(7).stem).includes(f.family), f.family)
  }
})

test('familiesIn：按考点名、别名、题干里的说法认母题', () => {
  assert.deepEqual(familiesIn('矩阵方程求解'), ['matrix_equation'])
  assert.deepEqual(familiesIn('设$A$为三阶方阵，且$AX=B+2X$，求$X$'), ['matrix_equation'])
  assert.deepEqual(familiesIn('解 XA = B'), ['matrix_equation'])
  assert.deepEqual(familiesIn('向量组的极大线性无关组'), ['max_independent_set'])
  assert.deepEqual(familiesIn('求一个最大无关组'), ['max_independent_set'])
  assert.deepEqual(familiesIn('行列式按行展开（代数余子式）'), ['cofactor_combination'])
  // 线性方程组 Ax = b（小写）与矩阵方程 AX = B 区分。
  assert.deepEqual(familiesIn('非齐次线性方程组 Ax=b 解的判定'), ['linear_system'])
  assert.deepEqual(familiesIn('二次型的正定性'), [])
  assert.deepEqual(familiesIn('需求价格弹性的计算'), ['econ_point_elasticity'])
  // 一段文字可以命中几个
  assert.deepEqual(familiesIn('求极大无关组，并计算代数余子式之和'), ['max_independent_set', 'cofactor_combination'])
})

test('新增母题的别名与题干：只把具体考点和计算题归到相应母题', () => {
  const matches = [
    ['四阶行列式', 'determinant'], ['求下列行列式的值', 'determinant'],
    ['矩阵求逆', 'inverse_matrix'], ['求 $A^{-1}$。', 'inverse_matrix'],
    ['初等变换求秩', 'matrix_rank'], ['计算矩阵 $A$ 的秩。', 'matrix_rank'],
    ['基础解系', 'linear_system'], ['求解下列非齐次线性方程组。', 'linear_system'],
    ['特征根', 'eigenpairs'], ['求矩阵 $A$ 的特征值及特征向量。', 'eigenpairs'],
    ['向量组的线性相关性', 'vector_dependence'], ['判定下列向量是否线性无关。', 'vector_dependence'],
    ['等可能概型', 'classical_probability'], ['从袋中不放回地摸取两个球，求两球同色的概率。', 'classical_probability'],
    ['条件概率公式', 'conditional_probability'], ['求 $P(A|B)$。', 'conditional_probability'],
    ['分情况求概率', 'total_probability'], ['利用全概率公式求次品率。', 'total_probability'],
    ['贝氏定理', 'bayes'], ['求后验概率。', 'bayes'],
    ['分布律', 'discrete_distribution'], ['求 $X$ 的分布列和数学期望。', 'discrete_distribution'],
    ['二项概型', 'binomial_distribution'], ['已知 $X$ 服从二项分布，求 $P(X=2)$。', 'binomial_distribution'],
    ['Poisson 分布', 'poisson_distribution'], ['已知 $X$ 服从泊松分布，求 $P(X=2)$。', 'poisson_distribution'],
  ]
  for (const [text, family] of matches) assert.deepEqual(familiesIn(text), [family], text)
  assert.deepEqual(familiesIn('条件概率与全概率、贝叶斯'), ['conditional_probability', 'total_probability', 'bayes'])

  const concepts = [
    '行列式的几何意义', '求行列式的几何意义', '逆矩阵的存在条件', '矩阵的秩的几何意义',
    '线性方程组解的结构', '特征值的定义与性质', '向量组线性相关的几何意义',
    '古典概型的定义', '条件概率与独立性的区别', '证明全概率公式', '贝叶斯定理的推导',
    '样本方差的无偏性', '分布列的定义', '二项分布的适用条件', '泊松分布的性质',
    '概率论', '成本函数的边际意义', '求微分方程的通解', '关系数据库的范式',
  ]
  for (const text of concepts) assert.deepEqual(familiesIn(text), [], text)
})

test('variantFamily：只认清单里的 id', () => {
  assert.equal(variantFamily('matrix_equation')?.label, '矩阵方程')
  assert.equal(variantFamily('constructor'), undefined)
  assert.equal(variantFamily('toString'), undefined)
  assert.equal(variantFamily(''), undefined)
})

test('步骤题识别具体算法，数学、物理和其他课程的同形术语各归本课', () => {
  const cases: [string, string[]][] = [
    ['变长子网掩码 VLSM', ['subnet_allocation']], ['用 LRU 计算缺页率', ['page_lru']],
    ['进程调度算法', ['schedule_fcfs', 'schedule_sjf', 'schedule_priority', 'schedule_rr']],
    ['卡诺图化简', ['logic_simplification']], ['折半查找', ['binary_search_comparisons']],
    ['最小生成树', ['mst_prim', 'mst_kruskal']], ['函数依赖下求属性闭包', ['attribute_closure']],
    ['折旧额计算', ['depreciation_straight_line', 'depreciation_double_declining', 'depreciation_years_sum']],
    ['二分法求函数零点', []], ['整数的唯一分解范式', []], ['求集合的拓扑闭包', []],
    ['按权值排序矩阵的行，选择主元', []], ['群的置换与轮换分解', []], ['用直线法拟合测量误差', []],
    ['Kruskal-Wallis 秩和检验', []], ['用 Kruskal 坐标分析视界', []], ['线性探测器的光电响应', []],
    ['热力学卡诺图中的等温线', []], ['FIFO 队列的入队和出队', []], ['借贷记账法的历史', []],
    ['卡诺热机的循环效率', ['carnot_efficiency']], ['条件极值', ['lagrange_extrema']],
  ]
  for (const [text, expected] of cases) assert.deepEqual(familiesIn(text), expected, text)
  const old = VARIANT_FAMILIES.slice(0, VARIANT_FAMILIES.findIndex(f => f.family === 'subnet_address'))
  const oldIds = new Set(old.map(f => f.family))
  for (const f of old) {
    for (const text of [f.label, ...[0, 7, 23].map(seed => f.make(seed).stem)]) {
      assert.ok(familiesIn(text).every(id => oldIds.has(id)), text)
    }
  }
})

test('微观经济学计算考点能出题，其他学科的相近说法仍归本课', () => {
  const samples: [string, string][] = [
    ['用中点公式计算需求的弧弹性', 'econ_arc_elasticity'],
    ['需求对收入的反应，求收入的需求弹性', 'econ_income_elasticity'],
    ['计算两种商品的交叉价格弹性', 'econ_cross_elasticity'],
    ['算每件从量税由谁承担', 'econ_unit_tax'], ['求供需均衡时的成交价', 'econ_market_equilibrium'],
    ['等产量线上求解厂商的成本最小化问题', 'econ_cost_min'],
    ['希克斯分解的补偿预算线', 'econ_price_effects'], ['用古诺模型求各自产量', 'econ_cournot'],
  ]
  for (const [topic, id] of samples) assert.ok(familiesIn(topic).some(f => f === id), topic)
  for (const topic of [
    '函数的齐次次数', '二阶齐次方程', '用中点公式近似定积分', '曲面的斜率与法向量', '弹性势能与弹性碰撞',
    '物体在斜面上的受力平衡', '载流线圈的互感系数', '材料的弹性模量', '算法的平均时间成本',
    '需求分析与规模估算', '数据库的交叉连接与互补视图', '操作系统的生产者消费者问题',
    '边际贡献与本量利分析', '存货的移动加权平均成本', '税负会计与应交税费分录', '递减余额折旧',
    '简述需求价格弹性的含义及影响因素', '垄断竞争的含义', '边际技术替代率',
    '从量税的会计分录', '三角形边的扩展线与平行线', '磁共振波谱 MRS 的物理原理', '运输网络的路径成本最小化', '库存成本最小化与经济订货量',
  ]) assert.ok(familiesIn(topic).every(id => !id.startsWith('econ_')), topic)
  const old = VARIANT_FAMILIES.filter(f => !f.family.startsWith('econ_'))
  for (const family of old) for (const text of [family.label, ...[0, 7, 23].map(seed => family.make(seed).stem)]) {
    assert.ok(familiesIn(text).every(id => !id.startsWith('econ_')), family.family)
  }
})
