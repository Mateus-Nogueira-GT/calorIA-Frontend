import { kcalFromMacros } from './day.js'

/**
 * OP3: a visão só garantia `≥ 0`. Um prato de 40 000 kcal passava e a confiança
 * era clampada e depois ignorada.
 */
export const VISION_MAX_KCAL = 3000
export const VISION_UNCERTAIN_BELOW = 0.5
const KCAL_MISMATCH_TOLERANCE = 0.25

export function sanitizeVisionResult(
  a: {
    calories: number
    protein: number
    carbs: number
    fat: number
    fiber?: number
    confidence: number
  },
  maxCalories = VISION_MAX_KCAL,
  /** skipKcalMismatch: kcal vindo da tabela (TACO) já é confiável; só a conta 4/4/9 é dispensada. */
  options: { skipKcalMismatch?: boolean } = {},
): {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number | null
  confidence: number
  uncertain: boolean
} {
  let protein = Math.max(0, Math.round(a.protein))
  let carbs = Math.max(0, Math.round(a.carbs))
  let fat = Math.max(0, Math.round(a.fat))
  let fiber = a.fiber == null ? null : Math.max(0, Math.round(a.fiber))
  let calories = Math.max(0, Math.round(a.calories))

  const expected = kcalFromMacros(protein, carbs, fat)
  if (
    !options.skipKcalMismatch &&
    expected > 0 &&
    Math.abs(calories - expected) / Math.max(calories, 1) > KCAL_MISMATCH_TOLERANCE
  ) {
    calories = Math.round(expected)
  }
  if (calories > maxCalories) {
    const factor = maxCalories / calories
    protein = Math.round(protein * factor)
    carbs = Math.round(carbs * factor)
    fat = Math.round(fat * factor)
    if (fiber != null) fiber = Math.round(fiber * factor)
    calories = maxCalories
  }

  const confidence = Math.min(1, Math.max(0, a.confidence))
  return {
    calories,
    protein,
    carbs,
    fat,
    fiber,
    confidence,
    uncertain: confidence < VISION_UNCERTAIN_BELOW,
  }
}
