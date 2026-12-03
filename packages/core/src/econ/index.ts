export {
  variantArcElasticity, variantCrossElasticity, variantIncomeElasticity, variantMarketEquilibrium,
  variantPointElasticity, variantSurplus, variantUnitTax,
} from './markets.ts'
export { variantCobbBundle, variantCobbDemand, variantComplements, variantMrs, variantPriceEffects, variantSubstitutes } from './consumers.ts'
export { variantCostMin, variantOutputMax, variantProductCost, variantReturns, variantShortRunCost, variantShortRunProduct } from './production.ts'
export { variantCompetitiveFirm, variantCournot, variantMonopoly, variantPriceDiscrimination } from './firms.ts'
export { variantQuasilinearDemand, variantProductivityCost } from './connections.ts'
export { verifyEconText, type EconGrade, type EconPartResult } from './verify.ts'
export type { EconKey, EconPart } from './answers.ts'
