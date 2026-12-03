import * as make from './index.ts'

// 独立考点名可命中，题干中的一般术语需有计算对象。跨题型的名称可以推荐多种练习。
const factorTopic = /^\s*(?:(?:生产)?扩展线(?:方程)?|(?=.*(?:生产要素|要素(?:价格|组合|配置|投入)|(?:厂商|生产|等成本|等产量).{0,8}扩展线))(?=.*(?:最优|最适|最小成本|扩展线)).{2,48})\s*$/m
const priceTopic = /^\s*(?:需求的?价格弹性|需求弹性的?(?:计算|测算|分类|求法|应用))(?:的?计算)?\s*$/m
const consumerTopic = /^\s*(?:效用最大化|消费者(?:效用最大化|最优选择|均衡))(?:的?计算)?\s*$/m

export const econFamilies = [
  { family: 'econ_point_elasticity', label: '需求价格点弹性', keywords: [/需求(?:价格的?|的价格)?点弹性|需求的?价格弹性(?:的?计算|系数)|(?:求|计算).{0,20}需求(?:的?价格)?弹性/, /需求弹性.{0,12}(?:收入|价格)/, priceTopic], make: make.variantPointElasticity },
  { family: 'econ_arc_elasticity', label: '需求价格弧弹性', keywords: [/(?:价格|需求)(?:的?价格)?(?:的)?弧弹性|需求.{0,20}中点公式|中点公式.{0,16}弹性|^\s*弧弹性(?:的计算|[（(]中点公式[）)])?\s*$/m], make: make.variantArcElasticity },
  { family: 'econ_income_elasticity', label: '需求收入弹性', keywords: [/恩格尔曲线|需求的?收入弹性|收入的?需求弹性|^\s*收入弹性(?:系数)?\s*$/m], make: make.variantIncomeElasticity },
  { family: 'econ_cross_elasticity', label: '需求交叉弹性', keywords: [/(?:需求|价格)的?交叉(?:价格)?弹性|交叉(?:价格|需求)弹性|^\s*交叉弹性(?:系数)?\s*$/m], make: make.variantCrossElasticity },
  { family: 'econ_market_equilibrium', label: '线性供求与均衡价格', keywords: [/供求.{0,10}均衡|供需.{0,10}均衡|市场均衡价格|均衡价格.{0,8}均衡(?:数|交易)量|^\s*市场均衡\s*$/m], make: make.variantMarketEquilibrium },
  { family: 'econ_unit_tax', label: '从量税与市场税负分担', keywords: [/从量税.{0,22}(?:分担|归宿|均衡|供给|需求|买方|卖方|承担)|(?:买方|卖方|供求|商品市场|每件).{0,24}从量税|市场.{0,8}税负(?:分担|归宿)|供[求需].{0,12}(?:单位税|税负)|^\s*从量税\s*$/m], make: make.variantUnitTax },
  { family: 'econ_surplus', label: '消费者剩余与生产者剩余', keywords: [/^(?![^\n]*拟线性)[^\n]*(?:消费者剩余|生产者剩余)/m], make: make.variantSurplus },
  { family: 'econ_mrs', label: '消费中的边际替代率', keywords: [/(?<!技术)边际替代率|商品的边际替代率|无差异曲线.{0,15}(?:斜率|替代率)|\bMRS_?\{?xy\b|^\s*MRS\s*$/im], make: make.variantMrs },
  { family: 'econ_cobb_demand', label: '从效用求两种商品的需求函数', keywords: [/效用.{0,24}需求函数|需求函数.{0,18}效用|(?:两种商品|消费者)的?需求函数|分别写出.{0,14}需求函数|柯布.{0,10}需求函数/, consumerTopic], make: make.variantCobbDemand },
  { family: 'econ_cobb_bundle', label: '柯布－道格拉斯效用最大化', keywords: [/柯布.{0,16}效用最大化|效用最大化.{0,20}(?:最优购买|购买量)|消费者.{0,12}最优购买量/, consumerTopic], make: make.variantCobbBundle },
  { family: 'econ_complements', label: '完全互补品的最优购买', keywords: [/完全互补(?:商品|品|偏好)|商品完全互补|固定比例.{0,8}(?:偏好|效用)/, consumerTopic], make: make.variantComplements },
  { family: 'econ_substitutes', label: '完全替代品的最优购买', keywords: [/完全替代(?:商品|品|偏好)|商品完全替代|线性效用.{0,12}最优/, consumerTopic], make: make.variantSubstitutes },
  { family: 'econ_price_effects', label: '希克斯替代效应与收入效应', keywords: [/替代效应.{0,16}收入效应|收入效应.{0,16}替代效应|希克斯(?:补偿|分解)|补偿预算线/], make: make.variantPriceEffects },
  { family: 'econ_short_run_product', label: '劳动产量与短期生产的合理区间', keywords: [/短期生产.{0,20}合理|(?:生产|要素).{0,12}合理投入|平均产量.{0,12}边际产量(?!、平均可变成本)|边际产量.{0,12}平均产量|劳动平均产量/], make: make.variantShortRunProduct },
  { family: 'econ_returns', label: '规模报酬与要素边际报酬', keywords: [/规模报酬|边际报酬.{0,8}(?:递减|变化|规律)|(?:单一|要素)边际报酬/], make: make.variantReturns },
  { family: 'econ_output_max', label: '成本既定求最大产量', keywords: [/(?:既定|给定)成本.{0,18}产量|成本(?:既定|给定|约束).{0,16}产量|(?:厂商|要素|生产函数).{0,12}产量最大化|最大产量.{0,12}(?:成本|要素)/, factorTopic], make: make.variantOutputMax },
  { family: 'econ_cost_min', label: '产量既定求最小成本', keywords: [/(?:既定|给定)产量.{0,18}成本|产量(?:既定|给定|约束).{0,16}成本|(?:厂商|产量|要素|等产量线).{0,16}成本最小化|生产函数.{0,20}(?:要素投入|投入要素).{0,12}成本/, factorTopic], make: make.variantCostMin },
  { family: 'econ_product_cost', label: '由短期生产函数推算成本', keywords: [/生产函数.{0,20}(?:推算|推导|推求|转换|与).{0,10}成本/], make: make.variantProductCost },
  { family: 'econ_short_run_cost', label: '短期总成本与停止营业点', keywords: [/停止营业点|停止生产点|短期(?:总|平均|边际)?成本.{0,16}(?:推导|函数|最低|边际成本)|(?:AVC|AC)\s*(?:的?最低点|最小值)/i], make: make.variantShortRunCost },
  { family: 'econ_competitive_firm', label: '完全竞争厂商的产量与利润', keywords: [/(?<!不)完全竞争(?:市场|行业)?(?:下的?|中)?(?:的)?(?:代表性)?厂商|(?<!不)完全竞争.{0,12}长期均衡/], make: make.variantCompetitiveFirm },
  { family: 'econ_monopoly', label: '单一定价垄断厂商的均衡', keywords: [/垄断厂商|完全垄断.{0,18}(?:定价|均衡|利润)|单一(?:价格|定价).{0,8}垄断/], make: make.variantMonopoly },
  { family: 'econ_price_discrimination', label: '三级价格歧视', keywords: [/(?:三级|第三[级度]|三度)价格歧视|分市场定价/], make: make.variantPriceDiscrimination },
  { family: 'econ_cournot', label: '古诺双寡头的产量竞争', keywords: [/古诺(?:双寡头|模型|均衡)|库尔诺(?:模型|均衡)|Cournot.{0,8}(?:双寡头|模型|均衡)/i], make: make.variantCournot },
  { family: 'econ_quasilinear_demand', label: '拟线性偏好下的需求与剩余', keywords: [/拟线性(?:偏好|效用).{0,16}(?:需求|剩余)|具有拟线性偏好|拟线性[^。]{0,40}消费者剩余/], make: make.variantQuasilinearDemand },
  { family: 'econ_productivity_cost', label: '劳动生产率与短期成本', keywords: [/劳动生产率.{0,12}短期成本|劳动的?平均产量.{0,18}平均可变成本|边际产量.{0,16}边际成本/], make: make.variantProductivityCost },
] as const
