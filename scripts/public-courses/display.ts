/**
 * 知识点说明给人看的版本：考点页的抽屉按纯文字显示说明，不渲染公式，所以带 $LaTeX$ 的说明在这里换成纯文字写法。
 * 大纲里的 desc 照旧用于出题提示词（改了会让出题的缓存全部失效），包里写的是这里的版本。
 */
export const DISPLAY: Record<string, string> = {
  'linear-algebra:cofactor': '代数余子式要带上符号 (−1)^(i+j)；把某一行换成一组系数，新行列式就是对应代数余子式的组合',
  'linear-algebra:cramer': '系数行列式 D 不为 0 时方程组有唯一解，xⱼ = Dⱼ / D',
  'linear-algebra:matrix-mult': '左边矩阵的列数等于右边矩阵的行数才能相乘，一般 AB ≠ BA',
  'linear-algebra:transpose-det': '(AB)ᵀ = BᵀAᵀ，|kA| = kⁿ|A|，|AB| = |A||B|，AA* = |A|E',
  'linear-algebra:inverse': '|A| ≠ 0 时可逆，用 (A | E) 做行变换或用伴随矩阵求逆',
  'linear-algebra:matrix-eq': 'AX = B 两边左乘 A⁻¹，或对 (A | B) 做行变换',
  'linear-algebra:homogeneous': 'R(A) < n 时有非零解，基础解系含 n − R(A) 个向量',
  'linear-algebra:nonhomogeneous': 'R(A) = R(A, b) 才有解，通解等于一个特解加上对应齐次方程组的通解',
  'linear-algebra:eigen': '解 |λE − A| = 0 求特征值，再解 (λE − A)x = 0 求特征向量',
  'linear-algebra:eigen-props': '特征值之和等于迹，之积等于行列式；会求 Aᵏ、A⁻¹ 的特征值',
  'linear-algebra:orthogonal': '内积和长度，施密特正交化，正交矩阵满足 QᵀQ = E',
  'calculus-1:two-limits': 'x→0 时 sin x / x → 1，x→∞ 时 (1 + 1/x)ˣ → e，以及它们的变形',
  'calculus-1:parametric': 'dy/dx = y′(t) / x′(t)，二阶导数再对 t 求一次导、除以 x′(t)',
  'calculus-1:differential': 'dy = f′(x)dx，微分与增量的关系和近似计算',
  'calculus-1:sub-first': '把被积式凑成 f(φ(x))·φ′(x)dx，换成对 φ(x) 积分',
  'calculus-1:sub-second': '令 x = φ(t) 去掉根号，积完再换回 x',
  'calculus-1:parts': '∫u dv = uv − ∫v du，按「反对幂三指」选 u',
  'calculus-1:variable-upper': '对 ∫ₐˣ f(t)dt 求导得 f(x)，上限是复合函数时再乘内层导数，常和洛必达法则一起考',
  'calculus-1:volume': '绕 x 轴旋转用 π∫y²dx，绕 y 轴可以用柱壳法',
  'calculus-1:first-linear': 'y′ + P(x)y = Q(x) 用通解公式或常数变易法',
  'probability:addition': 'P(A∪B) = P(A) + P(B) − P(AB)，P(A − B) = P(A) − P(AB)',
  'probability:cond': 'P(A|B) = P(AB) / P(B)，乘法公式 P(AB) = P(B)P(A|B)',
  'probability:independence': 'P(AB) = P(A)P(B)，独立重复试验',
  'probability:binomial': 'P(X = k) = Cₙᵏ pᵏ(1 − p)ⁿ⁻ᵏ，n 次独立重复试验中成功的次数',
  'probability:poisson': 'P(X = k) = λᵏe^(−λ) / k!，单位时间内稀有事件发生的次数',
  'probability:cdf': 'F(x) = P(X ≤ x)，单调不减、右连续，P(a < X ≤ b) = F(b) − F(a)',
  'probability:normal': 'X ~ N(μ, σ²) 时 (X − μ)/σ ~ N(0, 1)，标准化后查表求概率',
  'probability:expectation': '离散型 E(X) = Σxᵢpᵢ，连续型 E(X) = ∫x f(x)dx，期望的线性性质',
  'probability:variance': 'D(X) = E(X²) − [E(X)]²，D(aX + b) = a²D(X)，独立时方差可加',
  'probability:covariance': 'Cov(X, Y) = E(XY) − E(X)E(Y)，相关系数刻画线性关系，独立一定不相关',
  'probability:chebyshev': 'P(|X − EX| ≥ ε) ≤ D(X)/ε²，样本均值依概率收敛到期望',
}

/** 包里写的知识点说明 */
export const displayDesc = (courseId: string, key: string, desc: string): string => DISPLAY[`${courseId}:${key}`] ?? desc
