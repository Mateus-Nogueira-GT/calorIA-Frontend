import type { FastifyInstance } from 'fastify'

/**
 * Mesmo padrão de meal-scan-columns.ts: a migration 036 roda à mão no SQL
 * Editor do Supabase e o deploy pode chegar antes. Sem as colunas, o registro
 * do scanner é gravado como antes, sem a estimativa original da IA. Só o "sim" fica em cache.
 */
let known = false

export async function hasMealAiEstimateColumns(fastify: FastifyInstance): Promise<boolean> {
  if (known) return true
  const rows = await fastify.db<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'meal_items'
      AND column_name IN ('ai_weight_grams', 'ai_calories')
  `
  known = (rows[0]?.n ?? 0) === 2
  return known
}

/** Só para testes. */
export function __resetMealAiEstimateColumnsCache(): void {
  known = false
}
