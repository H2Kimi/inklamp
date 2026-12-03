/**
 * 母题清单：每个能换数出题的母题的 id、给学生看的名字、识别关键词（中文正则）和生成函数。
 * 后端拿考点名、别名和该考点的题干去匹配 keywords，决定这个考点能不能「换数练」。
 * 关键词不要写 g / y 标志（test() 会带状态）。
 */
import {
  variantDefiniteIntegral, variantDerivative, variantFirstOrderOde, variantIndefiniteIntegral, variantLimit,
} from './variants-calculus.ts'
import {
  variantDirectionalDerivative, variantDoubleIntegral, variantGradient, variantLagrangeExtrema,
  variantPartialDerivative, variantTotalDifferential,
} from './variants-multivariable.ts'
import { variantAlternatingSeries, variantPositiveSeries, variantPowerSeriesInterval, variantPowerSeriesSum } from './variants-series.ts'
import { variantSecondOrderOde } from './variants-second-order.ts'
import { variantDeterminant, variantEigenpairs, variantInverseMatrix, variantLinearSystem, variantMatrixRank, variantVectorDependence } from './variants-linear.ts'
import {
  variantBayes, variantBinomialDistribution, variantClassicalProbability, variantConditionalProbability, variantDiscreteDistribution,
  variantPoissonDistribution, variantTotalProbability,
} from './variants-probability.ts'
import { physicsFamilies } from './physics-families.ts'
import { stepFamilies } from '../steps/families.ts'
import { econFamilies } from '../econ/families.ts'
import type { Variant } from './variants.ts'
import { variantCofactorCombination, variantMatrixEquation, variantMaxIndependentSet } from './variants.ts'

interface FamilyDefinition {
  family: string
  /** 给学生看的名字 */
  label: string
  /** 命中任意一条就算这类题（考点名、别名、题干都用它匹配） */
  keywords: readonly RegExp[]
  /** 同一 seed 结果相同 */
  make: (seed: number) => Variant<{ family: string; seed: number; answerContent: string }>
}

// 外层积分的两处上下限后面紧跟另一个积分号，是累次积分的题干。
const integralStart = String.raw`(?:求|计算)\s*(?:下列\s*)?\$?\s*(?:\\displaystyle\s*)?\\int(?:\\limits)?\s*[_^]`
const integralBound = String.raw`(?:\{[^{}]*\}|[a-z\d])`
const nextIntegral = String.raw`\s*` + integralBound + String.raw`\s*[_^]\s*` + integralBound + String.raw`(?:\s|\\[,!])*\\int(?![a-zA-Z])`

const definitions = [
  {
    family: 'matrix_equation',
    label: '矩阵方程',
    // 「矩阵方程」或 AX = B、XA = B 这样的写法（大写 X，和 Ax = b 的线性方程组区分开）
    keywords: [/矩阵方程/, /(?<![A-Za-z\\])A\s*X\s*=\s*B/, /(?<![A-Za-z\\])X\s*A\s*=\s*B/],
    make: variantMatrixEquation,
  },
  {
    family: 'max_independent_set',
    label: '向量组的极大无关组',
    keywords: [/极大(?:线性)?无关(?:部分)?组/, /最大(?:线性)?无关(?:部分)?组/],
    make: variantMaxIndependentSet,
  },
  {
    family: 'cofactor_combination',
    label: '代数余子式的线性组合',
    keywords: [/代数余子式/],
    make: variantCofactorCombination,
  },
  {
    family: 'determinant',
    label: '行列式计算',
    keywords: [
      /^\s*(?:(?:[三四34]阶)?行列式(?:的?(?:计算|求值))?|拉普拉斯展开)\s*$/m,
      /行列式的?(?:求值|计算)/,
      /(?:计算|求(?:出|下列)?)\s*(?:下列\s*)?(?:[三四34]阶)?行列式(?!\s*的?\s*(?:几何意义|定义|性质|意义|概念|应用|展开法|展开公式))/,
      /(?:计算|求(?:出)?)\s*\$?\s*(?:\\det\b|\\begin\{vmatrix\})/,
    ],
    make: variantDeterminant,
  },
  {
    family: 'inverse_matrix',
    label: '逆矩阵',
    keywords: [
      /^\s*(?:(?:矩阵的?)?逆矩阵(?:的?(?:计算|求法|求解))?|矩阵求逆)\s*$/m,
      /求(?:出|解)?\s*(?:(?:下列|该)?矩阵\s*(?:\$[^$\n]+\$\s*)?的\s*)?逆矩阵(?!\s*的?\s*(?:定义|性质|意义|存在条件))/,
      /求\s*\$?\s*[A-Z]\s*\^\{?-1\}?(?=\s*[$。．，,；;!?]|$)/,
    ],
    make: variantInverseMatrix,
  },
  {
    family: 'matrix_rank',
    label: '矩阵的秩',
    keywords: [
      /^\s*(?:(?:(?:含)?参数)?矩阵的?秩(?:的?(?:计算|求法))?|秩的计算|初等变换求秩)\s*$/m,
      // 「秩」前面要有矩阵或记号（$A$、A），免得「要求秩序」「追求秩序感」里的「求秩」被认成求矩阵的秩
      /(?:求|计算)(?:出)?\s*(?:(?:下列|该|这个|此)\s*)?(?:矩阵\s*(?:\$[^$\n]+\$|[A-Z])?|\$[^$\n]+\$|(?<![A-Za-z])[A-Z](?![A-Za-z]))\s*(?:的\s*)?秩(?!序|\s*的?\s*(?:几何意义|意义|定义|性质|概念))/,
      /(?:求[^。；;\n]{0,40}使|取何值时)\s*矩阵\s*(?:(?:\$[^$\n]+\$|[A-Z])\s*)?的秩为\s*\$?[1-9]/,
    ],
    make: variantMatrixRank,
  },
  {
    family: 'linear_system',
    label: '线性方程组的求解与解的判定',
    keywords: [
      /^\s*(?:(?:非?齐次)?线性方程组(?:的?(?:求解(?:与解的判定)?|解的判定|解的情况|通解))?|基础解系(?:的求法)?)\s*$/m,
      /(?:求解|解)\s*(?:下列)?(?:非?齐次)?线性方程组(?!\s*的?\s*(?:定义|性质|解的结构|理论|几何意义))/,
      /线性方程组[^。；;\n]{0,80}(?:解的(?:情况|判定)|是否有解|解的个数|求(?:其|出)?(?:通解|基础解系))/,
      /求(?:出)?\s*(?:一组|一个)?基础解系(?!\s*的?\s*(?:定义|性质|意义))/,
    ],
    make: variantLinearSystem,
  },
  {
    family: 'eigenpairs',
    label: '特征值与特征向量',
    keywords: [
      /^\s*(?:矩阵的?)?特征(?:值(?:与|和|及)特征向量|值|向量|根)(?:的?(?:计算|求法))?\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:(?:下列)?矩阵\s*)?(?:(?:\$[^$\n]+\$|[A-Z])\s*)?(?:的\s*)?(?:全部|所有|各个|各)?特征(?:值|向量|根)(?!\s*的?\s*(?:几何意义|意义|定义|性质|概念|应用))/,
    ],
    make: variantEigenpairs,
  },
  {
    family: 'vector_dependence',
    label: '向量组线性相关性判定',
    keywords: [
      // 单独的「线性相关（性）」在统计里指相关分析，要带「向量」才算；「线性无关」「线性相关与线性无关」照认
      /^\s*(?:向量组?的?线性(?:相关|无关|独立)性?|线性相关[或与和及](?:线性)?无关性?|线性(?:无关|独立)性?)(?:的?(?:判定|判断))?\s*$/m,
      /(?:判定|判断|检验)[^。；;\n]{0,24}向量(?:组)?[^。；;\n]{0,100}(?:是否|的)\s*线性(?:相关|无关|独立)/,
      /向量组的?线性(?:相关性|无关性|独立性)(?:的)?(?:判定|判断)/,
    ],
    make: variantVectorDependence,
  },
  {
    family: 'classical_probability',
    label: '古典概型',
    keywords: [
      /^\s*(?:古典概型|等可能概型|不放回抽样(?:概率)?)(?:的?(?:计算|求概率))?\s*$/m,
      /(?:应用|用|利用)古典概型[^。；;\n]{0,24}(?:求|计算)[^。；;\n]{0,48}概率/,
      /不放回(?:地)?(?:任取|抽取|抽出|摸取)[^\n]{0,72}(?:求|计算)[^。；;\n]{0,48}概率/,
    ],
    make: variantClassicalProbability,
  },
  {
    family: 'conditional_probability',
    label: '条件概率',
    keywords: [
      /^\s*条件概率(?:公式|的?(?:计算|求法))?\s*$/m,
      /条件概率[、与和及](?=全概率|贝叶斯|贝氏)/,
      /(?:求|计算)(?:出)?\s*条件概率(?!\s*的?\s*(?:定义|意义|性质|概念))/,
      /求\s*\$?\s*P\s*\(\s*[A-Z]\s*(?:\||\\mid)\s*[A-Z]\s*\)/,
    ],
    make: variantConditionalProbability,
  },
  {
    family: 'total_probability',
    label: '全概率公式',
    keywords: [
      /^\s*(?:全概率(?:公式)?|分情况求概率)(?:的?(?:计算|求法))?\s*$/m,
      /(?:条件概率[、与和及]全概率(?:公式)?(?=$|[、与和及])|全概率(?:公式)?[、与和及](?=贝叶斯|贝氏))/,
      /(?:应用|利用|用|根据)\s*全概率(?:公式)?\s*[,，]?\s*(?:求|计算)/,
    ],
    make: variantTotalProbability,
  },
  {
    family: 'bayes',
    label: '贝叶斯公式',
    keywords: [
      /^\s*(?:(?:贝叶斯|贝氏)(?:公式|定理)?|逆概率|后验概率)(?:的?(?:计算|求法))?\s*$/m,
      /[、与和及](?:贝叶斯|贝氏)(?:公式|定理)?(?=$|[、与和及])/,
      /(?:应用|利用|用|根据)\s*(?:贝叶斯|贝氏)(?:公式|定理)?\s*[,，]?\s*(?:求|计算)/,
      /(?:求|计算)(?:出)?\s*(?:后验概率|逆概率)(?!\s*的?\s*(?:定义|意义|性质|概念))/,
    ],
    make: variantBayes,
  },
  {
    family: 'discrete_distribution',
    label: '离散型随机变量的分布列、期望与方差',
    keywords: [
      /^\s*(?:离散型?随机变量的?)?(?:分布列|分布律|数学期望|期望|方差)(?:[、与和及]\s*(?:数学期望|期望|方差))*(?:的?(?:计算|求法))?\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:\$[^$\n]+\$\s*)?(?:的\s*)?(?:分布列|分布律)(?!\s*的?\s*(?:定义|意义|性质|概念))/,
      /离散型?随机变量[^。；;\n]{0,64}(?:求|计算)[^。；;\n]{0,32}(?:数学期望|方差)/,
    ],
    make: variantDiscreteDistribution,
  },
  {
    family: 'binomial_distribution',
    label: '二项分布',
    keywords: [
      /^\s*(?:二项分布|二项概型|伯努利(?:概型|试验))(?:的?(?:概率计算|计算|求法))?\s*$/m,
      /(?:服从|应用|利用|用)二项分布[^。；;\n]{0,72}(?:求|计算)(?!\s*二项分布的?(?:定义|性质|期望|方差))/,
      /二项分布的概率计算/,
    ],
    make: variantBinomialDistribution,
  },
  {
    family: 'poisson_distribution',
    label: '泊松分布',
    keywords: [
      /^\s*(?:泊松分布|Poisson\s*分布)(?:的?(?:概率计算|计算|求法))?\s*$/im,
      /(?:服从|应用|利用|用)[^。；;\n]{0,24}泊松分布[^。；;\n]{0,48}(?:求|计算)(?!\s*泊松分布的?(?:定义|性质|期望|方差))/,
      /泊松分布的概率计算/,
    ],
    make: variantPoissonDistribution,
  },
  {
    family: 'derivative',
    label: '求导',
    keywords: [
      /^\s*(?:求导(?:法则)?|(?:函数的?|[一二高]阶)?导数(?:的?(?:计算|求法))?|(?:多项式|幂函数|指数函数|对数函数|三角函数|复合函数|乘积|商)(?:的)?(?:求导|求导法则|导数)|链式法则)\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:函数\s*\$[^$\n]+\$\s*的?\s*)?(?:一阶|二阶|高阶)?导数(?!\s*的?\s*(?:定义|性质|意义|概念|应用))/,
      /(?:求|计算)\s*\$?\s*[fy](?:'{1,2}|[′″])(?:\s*\(\s*x\s*\))?(?=\s*[$。．，,；;!?]|$)/,
    ],
    make: variantDerivative,
  },
  {
    family: 'indefinite_integral',
    label: '不定积分',
    keywords: [
      /^\s*(?:不定积分(?:的?(?:计算|求法|换元(?:积分)?法|分部积分法))?|求原函数|凑微分法?|换元积分法|分部积分法|有理函数积分|有理分式积分)\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:下列\s*)?不定积分(?!\s*的?\s*(?:定义|性质|意义|概念))/,
      /(?:求|计算)\s*(?:下列\s*)?\$?\s*(?:\\displaystyle\s*)?\\int(?![A-Za-z]|\s*(?:\\limits\s*)?[_^]|(?:\s|\\[,!])*\\int(?![a-zA-Z]))/,
    ],
    make: variantIndefiniteIntegral,
  },
  {
    family: 'definite_integral',
    label: '定积分',
    keywords: [
      /^\s*(?:定积分(?:的?(?:计算|求法|换元(?:积分)?法|分部积分法))?|牛顿\s*[-－—–]\s*莱布尼茨公式)\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:下列\s*)?定积分(?!\s*的?\s*(?:定义|性质|意义|概念|应用))/,
      new RegExp(integralStart + '(?!' + nextIntegral + ')'),
    ],
    make: variantDefiniteIntegral,
  },
  {
    family: 'limit',
    label: '函数极限',
    keywords: [
      /^\s*(?:(?:函数的?)?极限(?:的?(?:计算|求法)|与连续性?)?|(?:两个|第[一二]个?)?重要极限|等价无穷小(?:替换)?|洛[必比]达法则|(?:有理式在)?无穷远处的极限)\s*$/m,
      /(?:求|计算)(?:出)?\s*(?:下列\s*)?(?:函数的\s*)?极限(?!\s*(?:分布|概率|状态|的?\s*(?:定义|性质|意义|概念|存在性)))/,
      /(?:求|计算)\s*(?:下列\s*)?\$?\s*(?:\\displaystyle\s*)?\\lim_\{\s*x\s*\\to[^}]*\}(?![^$\n]*\b[PF]\s*(?:[_({]|\\left))/,
    ],
    make: variantLimit,
  },
  {
    family: 'first_order_ode',
    label: '一阶微分方程',
    keywords: [
      /^\s*(?:一阶(?:线性)?(?:常)?微分方程(?:的?(?:计算|求法|求解|通解|特解|初值问题))?|可分离变量(?:的?(?:一阶)?(?:微分)?方程)?|分离变量法|积分因子法)\s*$/m,
      /(?:求(?:解)?|解)\s*(?:下列\s*)?(?:一阶(?:线性)?(?:常)?|可分离变量的)微分方程(?!\s*的?\s*(?:定义|性质|意义|概念))/,
      /一阶(?:线性)?(?:常)?微分方程[^。；;\n]{0,80}求(?:其|出)?(?:通解|特解)/,
      /(?:求(?:解)?|解)\s*(?:下列\s*)?微分方程\s*\$(?![^$\n]*y(?:''|″))[^$\n]*\by['′][^$\n]*=/,
    ],
    make: variantFirstOrderOde,
  },
  {
    family: 'partial_derivative', label: '偏导数与二阶混合偏导数',
    keywords: [
      /^\s*(?:多元函数的?|二元函数的?)?(?:[一二高]阶)?(?:混合)?偏导(?:数)?(?:与二阶混合偏导数|的?(?:计算|求法))?\s*$/m,
      /(?:求|计算)[^。；;\n]{0,120}偏导(?:数)?(?!数|的(?:定义|意义))/,
      /偏导数[与和及、]全微分/,
      /(?:求|计算)\s*\$?\s*(?:[fz]_\{?[xy]{1,2}\}?(?![a-zA-Z])|\\[dt]?frac\{\\partial)/,
    ],
    make: variantPartialDerivative,
  },
  {
    family: 'total_differential', label: '全微分',
    keywords: [/^\s*(?:(?:多元|二元)函数的?)?全微分(?:的?(?:计算|求法))?\s*$/m, /(?:求|计算)[^。；;\n]{0,120}全微分(?!方程|的(?:定义|意义|存在条件))/,
      /偏导数[与和及、]全微分/],
    make: variantTotalDifferential,
  },
  {
    family: 'gradient', label: '梯度',
    keywords: [/^\s*(?:(?:多元|二元)?函数的?)?梯度(?:的?(?:计算|求法)|与方向导数)?\s*$/m,
      /方向导数[与和及、]梯度/, /(?:求|计算)[^。；;\n]{0,120}梯度(?!下降|法|的(?:定义|意义))/,
      /(?:求|计算)\s*\$?\s*(?:\\nabla|∇)\s*[fz]\b/],
    make: variantGradient,
  },
  {
    family: 'directional_derivative', label: '方向导数',
    keywords: [/^\s*(?:梯度与)?方向导数(?:与梯度|的?(?:计算|求法))?\s*$/m,
      /(?:求|计算)[^。；;\n]{0,160}方向导数(?!的(?:定义|意义))/],
    make: variantDirectionalDerivative,
  },
  {
    family: 'double_integral', label: '二重积分',
    keywords: [/^\s*(?:(?:矩形|[XYxy]\s*型)区域(?:上|内)?的?)?二重积分(?:的?(?:计算|求法|积分次序))?\s*$/m,
      /(?:求|计算)(?:出|下列)?\s*二重积分(?!的(?:定义|意义|性质))/, /(?:求|计算)\s*\$?\s*(?:\\displaystyle\s*)?(?:\\iint(?![a-zA-Z])|∬|\\int(?:\s|\\[,!])*\\int(?![a-zA-Z]))/,
      new RegExp(integralStart + nextIntegral)],
    make: variantDoubleIntegral,
  },
  {
    family: 'positive_series', label: '正项级数的敛散性',
    keywords: [/^\s*(?:(?:正项|几何|等比|[pP]\s*)级数(?:的?(?:收敛性|敛散性|判别法|审敛法|比较判别法|比值判别法))?|(?:极限比较|比较|比值)(?:判别|审敛)法)\s*$/m,
      /(?:判断|判别|判定|讨论)[^。；;\n]{0,24}(?:正项|几何|等比|[pP]\s*)级数/,
      /(?:用|根据)(?:极限比较|比较|比值)(?:判别|审敛)法[^。；;\n]{0,80}级数/],
    make: variantPositiveSeries,
  },
  {
    family: 'alternating_series', label: '交错级数',
    keywords: [/^\s*(?:交错级数(?:的?(?:敛散性|收敛性|判别法|绝对收敛与条件收敛))?|莱布尼[茨兹](?:判别|审敛)法|绝对收敛与条件收敛)\s*$/m,
      /(?:判断|判别|判定|讨论)[^。；;\n]{0,24}交[错替]级数/],
    make: variantAlternatingSeries,
  },
  {
    family: 'power_series_interval', label: '幂级数的收敛半径和收敛域',
    keywords: [/^\s*(?:幂级数的?)?(?:收敛半径(?:[、和与及]收敛(?:域|区间))?|收敛域|收敛区间)(?:的?(?:计算|求法))?\s*$/m,
      /(?:求|确定|计算)[^。；;\n]{0,250}(?:收敛半径|幂级数的?收敛(?:区间|域))/, /幂级数[^。；;\n]{0,200}收敛(?:区间|域)/],
    make: variantPowerSeriesInterval,
  },
  {
    family: 'power_series_sum', label: '幂级数的和函数',
    keywords: [/^\s*(?:简单)?幂级数(?:求和|的?和函数(?:的?(?:计算|求法))?)\s*$/m,
      /幂级数[^。；;\n]{0,200}和函数/, /(?:求|计算)(?:其|出)?\s*和函数/],
    make: variantPowerSeriesSum,
  },
  {
    family: 'lagrange_extrema', label: '拉格朗日乘数法与条件极值',
    keywords: [/^\s*(?:(?:多元|二元)函数的?)?(?:条件极值(?:的?(?:计算|求法))?|拉格朗日(?:乘数|乘子)法(?:与条件极值)?)\s*$/m,
      /(?:用|应用|利用)拉格朗日(?:乘数|乘子)法/, /(?:求|计算)[^。；;\n]{0,60}(?:条件极值|约束[^。；;\n]{0,60}(?:极值|最[大小]值))/],
    make: variantLagrangeExtrema,
  },
  {
    family: 'second_order_ode', label: '二阶常系数线性微分方程',
    keywords: [/(?:二阶常系数|常系数二阶)(?:非?齐次)?(?:线性)?(?:常)?微分方程(?!的(?:定义|意义))/,
      /二阶(?:非?齐次常系数(?:线性)?|(?:非?齐次)?线性常系数)(?:常)?微分方程/,
      /(?:解|求解?)\s*(?:下列)?微分方程\s*\$\s*(?:-?\d+\s*)?y(?:''|″)\s*(?:[+-]\s*(?:\d+\s*)?y['′]?\s*){0,2}=(?![^$\n]*y)/],
    make: variantSecondOrderOde,
  },
  ...physicsFamilies,
  ...stepFamilies,
  ...econFamilies,
] as const satisfies readonly FamilyDefinition[]

type Family = (typeof definitions)[number]
export type VariantFamilyId = Family['family']

export interface VariantFamily extends FamilyDefinition {
  family: VariantFamilyId
  make: (seed: number) => ReturnType<Family['make']>
}

export const VARIANT_FAMILIES: readonly VariantFamily[] = definitions

/** 按 id 找母题；不认识返回 undefined（用 find，不会碰到原型链上的 constructor 之类） */
export function variantFamily(id: string): VariantFamily | undefined {
  return VARIANT_FAMILIES.find((f) => f.family === id)
}

/** 一段文字命中了哪些母题 */
export function familiesIn(text: string): VariantFamilyId[] {
  return VARIANT_FAMILIES.filter((f) => f.keywords.some((re) => re.test(text))).map((f) => f.family)
}
