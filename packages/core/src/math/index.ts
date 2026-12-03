// math 模块的对外导出：有理数线代内核、答案核算、母题变式
export type { Q } from './rational.ts'
export {
  ONE,
  ZERO,
  frac,
  gcd,
  lcm,
  normalizeMathChars,
  parseRational,
  q,
  qAbs,
  qAdd,
  qCmp,
  qDiv,
  qEq,
  qInv,
  qIsInt,
  qIsZero,
  qMul,
  qNeg,
  qPow,
  qSign,
  qSub,
  qToLatex,
  qToNumber,
  qs,
  tryParseRational,
} from './rational.ts'

export {
  charPoly,
  cofactor,
  cofactorRowCombination,
  det,
  identity,
  inverse,
  matAdd,
  matEq,
  matMul,
  matScale,
  matSub,
  nullspace,
  polyEval,
  primitiveIntegerVector,
  rank,
  rationalEigenvalues,
  rref,
  shape,
  solveLeft,
  toIntMatrix,
  toLatexMatrix,
  toPlainMatrix,
  toQMatrix,
  toRationalMatrix,
  trace,
  transpose,
  zeros,
} from './matrix.ts'

export { extractLatexMatrices, parseMatrixInput, parseVectorList } from './parse.ts'
export type { CalculusExpression } from './calculus-expression.ts'
export { parseCalculusExpression } from './calculus-expression.ts'

export type { LinearRelations, VerifyResult } from './verify.ts'
export {
  extractChoiceLetters,
  formatLinearRelations,
  normalizeText,
  parseLinearRelations,
  parseScalarInput,
  verifyAnswer,
  verifyIndependentSet,
} from './verify.ts'

export type { Rng } from './random.ts'
export { createRng } from './random.ts'

export type { CofactorCombinationParams, MatrixEquationParams, MaxIndependentSetParams, Variant } from './variants.ts'
export { variantCofactorCombination, variantMatrixEquation, variantMaxIndependentSet } from './variants.ts'
export {
  variantDefiniteIntegral, variantDerivative, variantFirstOrderOde, variantIndefiniteIntegral, variantLimit,
} from './variants-calculus.ts'
export {
  variantDirectionalDerivative, variantDoubleIntegral, variantGradient, variantLagrangeExtrema, variantPartialDerivative, variantTotalDifferential,
} from './variants-multivariable.ts'
export { variantAlternatingSeries, variantPositiveSeries, variantPowerSeriesInterval, variantPowerSeriesSum } from './variants-series.ts'
export { variantSecondOrderOde } from './variants-second-order.ts'
export { variantDeterminant, variantEigenpairs, variantInverseMatrix, variantLinearSystem, variantMatrixRank, variantVectorDependence } from './variants-linear.ts'
export {
  variantBayes, variantBinomialDistribution, variantClassicalProbability, variantConditionalProbability, variantDiscreteDistribution,
  variantPoissonDistribution, variantTotalProbability,
} from './variants-probability.ts'
export {
  variantCollisionMomentum, variantImpulseMomentum, variantMechanicalEnergy, variantNewtonConnected, variantNewtonIncline,
  variantParticleKinematics, variantProjectileMotion, variantWorkKineticEnergy,
} from './physics-mechanics.ts'
export {
  variantAngularMomentum, variantHarmonicMotion, variantMechanicalWave, variantOscillationEnergy, variantParallelAxis, variantRotationalDynamics,
} from './physics-rotation-waves.ts'
export { variantCarnotEfficiency, variantIdealGas, variantThermodynamicProcess } from './physics-thermal.ts'
export { variantCapacitorNetwork, variantGaussField, variantPlateCapacitor, variantPointChargeField } from './physics-electric.ts'
export { variantAmpereField, variantBiotSavart, variantInducedEmf, variantLorentzOrbit, variantMotionalEmf } from './physics-magnetic.ts'
export * from '../steps/index.ts'
export * from '../econ/index.ts'

export type { VariantFamily, VariantFamilyId } from './families.ts'
export { VARIANT_FAMILIES, familiesIn, variantFamily } from './families.ts'

export type { CofactorCore, ExampleSteps, IndependentSetCore, MatrixEquationSteps, StepFact } from './steps.ts'
export {
  cofactorCore,
  cofactorSteps,
  exampleSteps,
  exampleStepsText,
  independentSetCore,
  independentSetSteps,
  matrixEquationCore,
  matrixEquationSteps,
  exampleFactsText,
  stemSteps,
} from './steps.ts'
export { splitVariant, prerequisiteStep, checkVariantParts, type TeachingStep, type CheckedPart } from './teaching.ts'
