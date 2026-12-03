/**
 * 线性代数：完整版（M2-F 的示例课只有 3 套示例卷，这里按常见教学大纲从行列式讲到二次型）。
 * 计算题能用母题的都用母题（答案由程序算），其余由模型起草，带矩阵的题由程序按矩阵重算核对。
 */
import type { CourseSpec } from '../spec.ts'

const course: CourseSpec = {
  id: 'linear-algebra',
  version: 1,
  name: '线性代数',
  prefix: 'la',
  subject: 'math',
  intro: '行列式、矩阵、线性方程组、特征值和二次型，计算题能换数字反复练',
  note: '知识点和分层按常见考法估计，以你们的教材和老师为准',
  check: 'matrix',
  guide: `填空题的答案要是一个数（例如行列式的值、秩、参数的值、某一个特征值），plain 写成 -3、1/2 这样；不要出答案是矩阵或向量的填空题。check 算出来的量要和 plain 一致。\n记号：矩阵用 \\begin{pmatrix}…\\end{pmatrix}，行列式用 \\begin{vmatrix}…\\end{vmatrix}，转置写 A^T，逆写 A^{-1}，秩写 R(A)，单位矩阵写 E。
数字取小整数，算出来的结果最好也是整数或简单分数。
题干里写出具体矩阵、要算行列式 / 秩 / 逆矩阵 / 乘积 / 矩阵方程 / 基础解系 / 特征值时，给 check：
{"kind":"det|rank|inverse|product|solve|nullspace|nullity|eigenvalues","A":[[行],[行]],"B":[[…]]}（A、B 必须和题干里写的矩阵完全一样；solve 是 AX=B 的唯一解；nullity 是基础解系里向量的个数）。
特征值有多个时 plain 写成「1, 2, 2」这样用逗号隔开。`,
  chapters: [
    {
      title: '行列式',
      lessons: [
        {
          key: 'det-basic',
          title: '行列式的定义与性质',
          goal: '会用对角线法则和性质化简行列式',
          points: [
            { key: 'det-def', name: '行列式的定义', aliases: ['逆序数', '二阶三阶行列式'], desc: '二三阶行列式的对角线法则，n 阶行列式按排列逆序数展开的定义', tier: 'low' },
            { key: 'det-props', name: '行列式的性质', aliases: ['行列式性质'], desc: '转置不变、换两行变号、某行提公因子、一行的倍数加到另一行不变', tier: 'key' },
          ],
        },
        {
          key: 'det-calc',
          title: '行列式的计算',
          goal: '会化三角形、按行展开计算行列式，会算代数余子式的组合',
          points: [
            { key: 'det-calc', name: '行列式的计算', aliases: ['计算行列式'], desc: '用性质化成上三角，或者先造零再按行（列）展开', tier: 'must', families: ['determinant'] },
            { key: 'cofactor', name: '余子式与代数余子式', aliases: ['按行展开', '代数余子式'], desc: '代数余子式带符号 $(-1)^{i+j}$；某行元素换成系数后的行列式就是代数余子式的组合', tier: 'key', families: ['cofactor_combination', 'cofactor_combination'] },
            { key: 'cramer', name: '克拉默法则', aliases: ['克莱姆法则'], desc: '系数行列式不为 0 时方程组有唯一解 $x_j=D_j/D$', tier: 'low', hint: '解方程组的题用 2 元或 3 元、解是小整数；check 写 solve：A 是系数矩阵，B 是常数项那一列（写成 n 行 1 列），题干里用矩阵形式写出系数矩阵' , think: true, requireCheck: true },
          ],
        },
      ],
    },
    {
      title: '矩阵及其运算',
      lessons: [
        {
          key: 'matrix-ops',
          title: '矩阵的运算',
          goal: '会做矩阵乘法、转置，知道乘法不满足交换律',
          points: [
            { key: 'matrix-mult', name: '矩阵的乘法', aliases: ['矩阵运算', '矩阵的线性运算'], desc: '左矩阵的列数等于右矩阵的行数才能相乘，一般 $AB\\ne BA$', tier: 'key' },
            { key: 'transpose-det', name: '转置与方阵的行列式', aliases: ['方阵的行列式', '伴随矩阵'], desc: '$(AB)^T=B^TA^T$，$|kA|=k^n|A|$，$|AB|=|A||B|$，$AA^*=|A|E$', tier: 'key', hint: '多出求行列式的值（|kA|、|AB|、|A^{-1}|、|A^*| 这类），答案是一个数。问 (AB)^T 这类不能直接用 check 算的量时 check 写 null' },
          ],
        },
        {
          key: 'inverse',
          title: '逆矩阵与矩阵方程',
          goal: '会判断可逆、用初等变换求逆，会解矩阵方程',
          points: [
            { key: 'inverse', name: '逆矩阵的求法', aliases: ['求逆矩阵', '可逆矩阵'], desc: '$|A|\\ne0$ 时可逆，用 $(A\\,|\\,E)$ 行变换或伴随矩阵求逆', tier: 'must', families: ['inverse_matrix'] },
            { key: 'matrix-eq', name: '矩阵方程', aliases: ['解矩阵方程'], desc: '$AX=B$ 两边左乘 $A^{-1}$，或对 $(A\\,|\\,B)$ 做行变换', tier: 'must', families: ['matrix_equation'], hint: '填空题问 X 的某一个元素或者 |X| 时 check 写 null；只有答案就是 X 本身时才写 solve' },
          ],
        },
        {
          key: 'rank',
          title: '初等变换与矩阵的秩',
          goal: '会用初等行变换化阶梯形并读出秩，会求含参数矩阵的秩',
          points: [
            { key: 'elementary', name: '初等变换与初等矩阵', aliases: ['初等矩阵', '行阶梯形'], desc: '三种初等行变换，左乘初等矩阵相当于做一次行变换', tier: 'low' },
            { key: 'rank', name: '矩阵的秩', aliases: ['求矩阵的秩'], desc: '化成行阶梯形后非零行的个数，初等变换不改变秩', tier: 'must', families: ['matrix_rank'] },
          ],
        },
      ],
    },
    {
      title: '线性方程组与向量组',
      lessons: [
        {
          key: 'linear-system',
          title: '线性方程组的解',
          goal: '会判断解的情况，会写齐次方程组的基础解系和非齐次方程组的通解',
          points: [
            { key: 'homogeneous', name: '齐次线性方程组与基础解系', aliases: ['基础解系'], desc: '$R(A)<n$ 时有非零解，基础解系含 $n-R(A)$ 个向量', tier: 'must', families: ['linear_system'] },
            { key: 'nonhomogeneous', name: '非齐次线性方程组的通解', aliases: ['线性方程组的求解', '解的判定'], desc: '$R(A)=R(A,b)$ 才有解，通解等于特解加对应齐次方程组的通解', tier: 'must', families: ['linear_system'] },
          ],
        },
        {
          key: 'vectors',
          title: '向量组的线性相关性',
          goal: '会判断向量组线性相关，会求极大无关组并表示其余向量',
          points: [
            { key: 'dependence', name: '线性相关与线性无关', aliases: ['线性相关性', '向量组的线性相关性'], desc: '存在不全为零的系数使组合为零就线性相关，用秩和向量个数比较来判断', tier: 'must', families: ['vector_dependence'] },
            { key: 'max-independent', name: '极大无关组与向量组的秩', aliases: ['极大线性无关组'], desc: '把向量按列排成矩阵做行变换，主元所在列就是一个极大无关组', tier: 'key', families: ['max_independent_set'] },
            { key: 'vector-space', name: '向量空间的基与维数', aliases: ['基与维数', '坐标'], desc: '向量空间的一组基和维数，向量在基下的坐标', tier: 'low' },
          ],
        },
      ],
    },
    {
      title: '特征值与二次型',
      lessons: [
        {
          key: 'eigen',
          title: '特征值与特征向量',
          goal: '会解特征方程求特征值和特征向量，会用特征值的性质算行列式和迹',
          points: [
            { key: 'eigen', name: '特征值与特征向量的计算', aliases: ['特征值', '特征向量'], desc: '解 $|\\lambda E-A|=0$ 求特征值，再解 $(\\lambda E-A)x=0$ 求特征向量', tier: 'must', families: ['eigenpairs', 'eigenpairs'] },
            { key: 'eigen-props', name: '特征值的性质', aliases: ['迹'], desc: '特征值之和等于迹，之积等于行列式，$A^k$、$A^{-1}$ 的特征值', tier: 'key' },
          ],
        },
        {
          key: 'similar',
          title: '相似矩阵与对角化',
          goal: '会判断矩阵能否对角化，会用正交矩阵把实对称矩阵对角化',
          points: [
            { key: 'diagonalize', name: '相似矩阵与对角化', aliases: ['相似对角化'], desc: '有 n 个线性无关的特征向量才能对角化，相似矩阵特征值相同', tier: 'key' },
            { key: 'orthogonal', name: '向量的内积与正交化', aliases: ['施密特正交化', '正交矩阵'], desc: '内积和长度，施密特正交化，正交矩阵 $Q^TQ=E$', tier: 'low', hint: '施密特正交化只用两个向量，答案唯一；也可以问内积、长度、是否正交、正交矩阵的行列式' },
            { key: 'symmetric', name: '实对称矩阵的对角化', aliases: ['正交相似对角化'], desc: '实对称矩阵的特征值都是实数，不同特征值的特征向量正交，一定能正交对角化', tier: 'key' },
          ],
        },
        {
          key: 'quadratic',
          title: '二次型',
          goal: '会写二次型的矩阵，化标准形，判断正定',
          points: [
            { key: 'quad-matrix', name: '二次型及其矩阵', aliases: ['二次型的矩阵', '二次型的秩'], desc: '平方项系数放对角线，交叉项系数对半放两边，得到对称矩阵', tier: 'key',
              manual: [{
                type: 'math_steps',
                stem: '设二次型 $f(x_1,x_2,x_3)=x_1^2+3x_2^2+2x_3^2+2x_1x_2-2x_2x_3$。（1）写出 $f$ 的矩阵 $A$；（2）求这个二次型的秩。',
                answer: '$A=\\begin{pmatrix}1&1&0\\\\1&3&-1\\\\0&-1&2\\end{pmatrix}$，秩为 $3$',
                solution: '1. 平方项的系数放在主对角线上：$a_{11}=1$，$a_{22}=3$，$a_{33}=2$。\n2. 交叉项的系数对半分到两边：$x_1x_2$ 的系数是 $2$，$a_{12}=a_{21}=1$；$x_2x_3$ 的系数是 $-2$，$a_{23}=a_{32}=-1$；没有 $x_1x_3$ 项，$a_{13}=a_{31}=0$。\n3. 所以 $A=\\begin{pmatrix}1&1&0\\\\1&3&-1\\\\0&-1&2\\end{pmatrix}$。\n4. 按第一行展开：$|A|=1\\times(3\\times2-1)-1\\times(1\\times2-0)=5-2=3\\neq0$，所以 $R(A)=3$。\n答案：$A=\\begin{pmatrix}1&1&0\\\\1&3&-1\\\\0&-1&2\\end{pmatrix}$，二次型的秩为 $3$',
                rubric: [{ text: '对角线和交叉项都放对，写出矩阵 A', score: 6 }, { text: '算出 |A|=3（或化成阶梯形）', score: 2 }, { text: '得出秩为 3', score: 2 }],
              }] },
            { key: 'standard-form', name: '化二次型为标准形', aliases: ['标准形', '配方法'], desc: '用正交变换（特征值作系数）或配方法化成只有平方项', tier: 'key',
              manual: [{
                type: 'choice_single',
                stem: '二次型 $f(x_1,x_2)=x_1^2+4x_1x_2+x_2^2$ 经正交变换化成的标准形是（ ）',
                options: ['$3y_1^2-y_2^2$', '$y_1^2+y_2^2$', '$5y_1^2-3y_2^2$', '$3y_1^2+y_2^2$'],
                answer: 'A',
                solution: '二次型的矩阵是 $A=\\begin{pmatrix}1&2\\\\2&1\\end{pmatrix}$。\n$|\\lambda E-A|=(\\lambda-1)^2-4=(\\lambda-3)(\\lambda+1)$，特征值是 $3$ 和 $-1$。\n正交变换下标准形的系数就是特征值，所以标准形是 $3y_1^2-y_2^2$（两项的先后可以对调）。其余三个选项的系数都不是 $3$ 和 $-1$。\n答案：A',
              }, {
                type: 'blank',
                stem: '二次型 $f(x_1,x_2)=5x_1^2+4x_1x_2+2x_2^2$ 经正交变换化成标准形 $\\lambda_1y_1^2+\\lambda_2y_2^2$（$\\lambda_1<\\lambda_2$），则 $\\lambda_1=$ ____。',
                answer: '$1$',
                plain: '1',
                solution: '二次型的矩阵是 $A=\\begin{pmatrix}5&2\\\\2&2\\end{pmatrix}$。\n$|\\lambda E-A|=(\\lambda-5)(\\lambda-2)-4=\\lambda^2-7\\lambda+6=(\\lambda-1)(\\lambda-6)$，特征值是 $1$ 和 $6$。\n正交变换下标准形的系数就是特征值，较小的一个是 $1$。\n答案：$1$',
              }], hint: '答案要唯一：问正交变换下的标准形（系数是特征值，按从小到大写）、正负惯性指数或规范形，不要问配方法用的变换' },
            { key: 'positive-definite', name: '正定二次型', aliases: ['正定矩阵'], desc: '特征值全正或各阶顺序主子式全正就是正定', tier: 'key', hint: '用 2 阶或 3 阶矩阵、数字小；含参数的题参数只出现在一处，用顺序主子式列不等式，范围是简单的区间；选择题的四个二次型写在选项里' , think: true },
          ],
        },
      ],
    },
  ],
  rejects: [
    { text: '则 $A_{13}+2A_{23}-A_{33}=$', reason: '答案算错了（应为 −26），两次作答错得一样' },
    { text: '下列矩阵中，可逆的是（ ）', reason: '有两个选项都可逆' },
    { text: '则 $A$ 的一个特征值是（ ）', reason: '1 和 3 都是特征值，有两个正确选项' },
    { text: '(3) 判断 $f$ 是否正定，并说明理由。', reason: '三阶顺序主子式是 −7，不正定，参考答案错了' },
    { text: '+2x_1x_2+2x_1x_3$ 在正交变换下的标准形是', reason: '四个选项都不对（特征值之和应为 6、之积应为 1）' },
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
