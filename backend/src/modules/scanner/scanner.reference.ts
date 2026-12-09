import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'

/**
 * Tabela de referência do scanner (foods.scanner_key, migration 037), em
 * memória por 10 min. Valores por 100 g; a porção caseira é opcional.
 */
export type ReferenceFood = {
  key: string
  name: string
  per100g: { calories: number; protein: number; carbs: number; fat: number; fiber: number }
  household: { label: string; grams: number } | null
}

type Loaded = { foods: ReferenceFood[]; fingerprint: string }

const TTL_MS = 600_000
const RETRY_AFTER_ERROR_MS = 30_000
const EMPTY: Loaded = { foods: [], fingerprint: '' }

// Guarda também o resultado "sem coluna" pelo TTL: aplicar a 037 depois é
// detectado em até 10 min, sem redeploy.
let cache: { value: Loaded; at: number } | null = null

interface Row {
  scanner_key: string
  name: string
  calories: string | number | null
  protein_g: string | number | null
  carbs_g: string | number | null
  fat_g: string | number | null
  fiber_g: string | number | null
  serving_label: string | null
  serving_size_g: string | number | null
}

function toNum(v: string | number | null): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function toFood(r: Row): ReferenceFood | null {
  const calories = toNum(r.calories)
  const protein = toNum(r.protein_g)
  const carbs = toNum(r.carbs_g)
  const fat = toNum(r.fat_g)
  const fiber = toNum(r.fiber_g)
  if (calories === null || protein === null || carbs === null || fat === null || fiber === null) {
    return null
  }
  const grams = toNum(r.serving_size_g)
  const household =
    r.serving_label && grams !== null && grams > 0 ? { label: r.serving_label, grams } : null
  return {
    key: r.scanner_key,
    name: r.name,
    per100g: { calories, protein, carbs, fat, fiber },
    household,
  }
}

function fingerprintOf(foods: ReferenceFood[]): string {
  if (foods.length === 0) return ''
  const sorted = [...foods].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12)
}

export async function loadReferenceFoods(fastify: FastifyInstance): Promise<Loaded> {
  const now = Date.now()
  if (cache && now - cache.at < TTL_MS) return cache.value
  try {
    const cols = await fastify.db<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'foods' AND column_name = 'scanner_key'
    `
    if ((cols[0]?.n ?? 0) < 1) {
      cache = { value: EMPTY, at: now }
      return EMPTY
    }
    const rows = await fastify.db<Row[]>`
      SELECT scanner_key, name, calories, protein_g, carbs_g, fat_g, fiber_g,
             serving_label, serving_size_g
      FROM foods
      WHERE scanner_key IS NOT NULL AND is_active
      ORDER BY scanner_key
    `
    const foods = rows.map(toFood).filter((f): f is ReferenceFood => f !== null)
    const value = { foods, fingerprint: fingerprintOf(foods) }
    cache = { value, at: now }
    return value
  } catch (err) {
    fastify.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'scanner: falha ao carregar a tabela de referência',
    )
    // Recua: guarda o valor anterior (ou vazio) e só tenta de novo em ~30 s.
    const fallback = cache?.value ?? EMPTY
    cache = { value: fallback, at: now - TTL_MS + RETRY_AFTER_ERROR_MS }
    return fallback
  }
}

/** Valores para o peso informado, sem arredondar (o scanner sanitiza depois). */
export function nutritionFor(food: ReferenceFood, weightGrams: number) {
  const k = weightGrams / 100
  const p = food.per100g
  return {
    calories: p.calories * k,
    protein: p.protein * k,
    carbs: p.carbs * k,
    fat: p.fat * k,
    fiber: p.fiber * k,
  }
}

/** Só para testes. */
export function __resetReferenceFoodsCache(): void {
  cache = null
}
