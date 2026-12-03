// 第一项是学生看到的名字，后续别名也可写在等号左边。
type Kind = 'number' | 'magnitude' | 'choice' | 'demand' | 'output' | 'labor' | 'line'
const fields = {
  priceElasticity: ['Ed', 'magnitude', '价格弹性', '需求价格弹性', '弹性'],
  incomeElasticity: ['Em', 'number', 'Ei', '收入弹性', '弹性'],
  crossElasticity: ['Exy', 'number', '交叉弹性', '弹性'],
  category: ['类型', 'choice', '分类', '商品类型', '弹性类型', '关系'],
  price: ['P', 'number', '均衡价格', '价格'], quantity: ['Q', 'number', '均衡数量', '产量', '交易量'],
  buyerPrice: ['Pc', 'number', 'Pd', '买价', '买方价'], sellerPrice: ['Ps', 'number', 'Pp', '卖价', '卖方价'],
  buyerTax: ['买方每件税负', 'number', '买方税负', '消费者税负'], sellerTax: ['卖方每件税负', 'number', '卖方税负', '生产者税负'],
  consumerSurplus: ['CS', 'number', '消费者剩余'], producerSurplus: ['PS', 'number', '生产者剩余'],
  mrs: ['MRSxy', 'number', 'MRS', '边际替代率'],
  demandX: ['x需求', 'demand', 'x', 'x需求函数'], demandY: ['y需求', 'demand', 'y', 'y需求函数'],
  x: ['x', 'number', 'x*', 'x1'], y: ['y', 'number', 'y*', 'x2'], utility: ['U', 'number', 'U*', '总效用', '最大效用'],
  total: ['总效应', 'number'], substitution: ['替代效应', 'number'], income: ['收入效应', 'number'],
  apFormula: ['AP(L)', 'labor', 'APL', 'AP'], mpFormula: ['MP(L)', 'labor', 'MPL', 'MP'],
  avcLabor: ['AVC(L)', 'labor', 'AVC'], mcLabor: ['MC(L)', 'labor', 'MC'],
  tp: ['TP', 'number', '总产量'], ap: ['AP', 'number', '平均产量'], mp: ['MP', 'number', '边际产量'],
  low: ['L下', 'number', '下限', 'L1'], high: ['L上', 'number', '上限', 'L2'],
  degree: ['齐次次数', 'number', '次数'], scale: ['规模报酬', 'choice'],
  laborReturns: ['劳动边际报酬', 'choice', '劳动'], capitalReturns: ['资本边际报酬', 'choice', '资本'],
  labor: ['L', 'number', '劳动量'], capital: ['K', 'number', '资本量'], cost: ['C', 'number', 'TC', '最小成本'],
  expansion: ['K(L)', 'line', 'K', 'L', 'L(K)', 'K/L', 'L/K', '扩展线'],
  tc: ['TC', 'output', 'TC(Q)', '总成本'], tvc: ['TVC', 'output', 'TVC(Q)', 'VC', '可变成本'],
  avc: ['AVC', 'output', 'AVC(Q)', '平均可变成本'], ac: ['AC', 'output', 'AC(Q)', 'ATC', '平均成本'],
  mc: ['MC', 'output', 'MC(Q)', '边际成本'],
  shutdownQ: ['停产点产量', 'number', 'Q停', 'Qavc'], shutdownP: ['停产点价格', 'number', 'P停', 'AVCmin'],
  minCostQ: ['AC最低时产量', 'number', 'Qac'], minCost: ['最低AC', 'number', 'ACmin'],
  profit: ['利润', 'number', 'π', 'pi'], longPrice: ['长期价格', 'number', '长期均衡价格', 'PL'],
  qOne: ['Q1', 'number'], qTwo: ['Q2', 'number'], pOne: ['P1', 'number'], pTwo: ['P2', 'number'],
  profitOne: ['利润1', 'number', 'π1'], profitTwo: ['利润2', 'number', 'π2'],
} as const satisfies Record<string, readonly [string, Kind, ...string[]]>

export type EconKey = keyof typeof fields
export type EconEntry = readonly [EconKey, string | number]
export type EconPart = { key: EconKey; label: string; kind: Kind; value: string }
export const econFields = fields
export const econPrefix = '微观经济·'
