import { beforeEach, describe, expect, it } from 'vitest'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import { MEAL_LIMITS, addMealBodySchema, updateMealBodySchema } from './food-log.schemas.js'
import { addMeal, getSummary, listMeals, updateMeal } from './food-log.service.js'
import { __resetMealAiEstimateColumnsCache } from './meal-ai-estimate-columns.js'
import { __resetMealFiberColumnsCache } from './meal-fiber-columns.js'
import { __resetMealIdempotencyColumnCache } from './meal-idempotency-column.js'
import { __resetMealScanColumnsCache } from './meal-scan-columns.js'

const USER = '11111111-1111-1111-1111-111111111111'
const MEAL = '22222222-2222-2222-2222-222222222222'
const COLS = 'information_schema.columns'
const body = {
  name: 'Arroz',
  calories: 200,
  protein: 4,
  carbs: 44,
  fat: 1,
  mealType: 'lunch' as const,
}

beforeEach(() => {
  __resetMealFiberColumnsCache()
  __resetMealScanColumnsCache()
  __resetMealAiEstimateColumnsCache()
  __resetMealIdempotencyColumnCache()
})

describe('listMeals — fibra', () => {
  it('devolve total_fiber como número, e null quando não há dado', async () => {
    const row = {
      id: MEAL,
      name: 'Arroz',
      meal_type: 'lunch',
      total_calories: '200',
      total_protein: '4',
      total_carbs: '44',
      total_fat: '1',
      logged_at: '2026-10-12 12:00:00+00',
    }
    const { fastify } = fakeFastify([
      [
        'FROM meals',
        [
          { ...row, total_fiber: '3.50' },
          { ...row, id: 'x', total_fiber: null },
        ],
      ],
    ])
    const meals = await listMeals(fastify, USER, '2026-10-12')
    expect(meals[0].fiber).toBe(3.5)
    expect(meals[1].fiber).toBeNull()
  })
})

describe('addMeal — fibra', () => {
  it('com a migration 022: grava fiber_g', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-10-12 12:00:00+00' }]],
    ])
    const meal = await addMeal(fastify, USER, { ...body, fiber: 5 })
    expect(meal.fiber).toBe(5)
    const item = calls.find((c) => c.sql.includes('INSERT INTO meal_items'))
    expect(item?.sql).toContain('fiber_g')
    expect(item?.params).toContain(5)
  })

  it('sem a migration 022: grava como antes e devolve fiber null', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 0 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-10-12 12:00:00+00' }]],
    ])
    const meal = await addMeal(fastify, USER, { ...body, fiber: 5 })
    expect(meal.fiber).toBeNull()
    const item = calls.find((c) => c.sql.includes('INSERT INTO meal_items'))
    expect(item?.sql).not.toContain('fiber_g')
  })
})

describe('updateMeal', () => {
  it('atualiza nome/tipo e troca o item da refeição pelos novos valores', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['UPDATE meals', [{ id: MEAL, logged_at: '2026-10-12 12:00:00+00', meal_type: 'dinner' }]],
    ])
    const meal = await updateMeal(fastify, USER, MEAL, { ...body, mealType: 'dinner', fiber: null })
    expect(meal).toMatchObject({
      id: MEAL,
      name: 'Arroz',
      calories: 200,
      fiber: null,
      mealType: 'dinner',
    })
    const update = calls.find((c) => c.sql.includes('UPDATE meals'))
    expect(update?.params).toEqual(expect.arrayContaining([MEAL, USER]))
    expect(calls.some((c) => c.sql.includes('DELETE FROM meal_items'))).toBe(true)
    expect(calls.some((c) => c.sql.includes('INSERT INTO meal_items'))).toBe(true)
  })

  it('refeição inexistente ou de outro usuário → 404 MEAL_NOT_FOUND', async () => {
    const { fastify } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['UPDATE meals', []],
    ])
    await expect(updateMeal(fastify, USER, MEAL, body)).rejects.toMatchObject({
      statusCode: 404,
      code: 'MEAL_NOT_FOUND',
    })
  })

  it('sem a migration 022: edita sem tocar em fiber_g', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 0 }]],
      ['UPDATE meals', [{ id: MEAL, logged_at: '2026-10-12 12:00:00+00', meal_type: 'lunch' }]],
    ])
    const meal = await updateMeal(fastify, USER, MEAL, { ...body, fiber: 4 })
    expect(meal.fiber).toBeNull()
    // A checagem de colunas (information_schema) cita fiber_g no texto; o que
    // importa é que nenhuma escrita toque na coluna.
    const writes = calls.filter((c) => !c.sql.includes(COLS))
    expect(writes.some((c) => c.sql.includes('fiber_g'))).toBe(false)
  })
})

describe('updateMealBodySchema', () => {
  it('exige mealType: um PATCH sem tipo não pode zerar o grupo da refeição', () => {
    const { mealType: _omit, ...semTipo } = body
    expect(updateMealBodySchema.safeParse(semTipo).success).toBe(false)
    expect(updateMealBodySchema.safeParse(body).success).toBe(true)
  })
})

describe('peso revisado do scanner', () => {
  it('grava as gramas recebidas na coluna quantity_g existente', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-10-22 12:00:00+00' }]],
    ])
    await addMeal(fastify, USER, { ...body, weightGrams: 250 })
    expect(calls.find((c) => c.sql.includes('INSERT INTO meal_items'))?.params).toEqual(
      expect.arrayContaining([250]),
    )
  })
  it('edição de cliente sem campo peso preserva a quantidade salva', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['UPDATE meals', [{ id: MEAL, logged_at: '2026-10-22 12:00:00+00', meal_type: 'lunch' }]],
      ['SELECT quantity_g', [{ quantity_g: '275.5' }]],
    ])
    await updateMeal(fastify, USER, MEAL, body)
    expect(calls.find((c) => c.sql.includes('INSERT INTO meal_items'))?.params).toContain(275.5)
  })
})

describe('getSummary — registro impossível não entra na soma', () => {
  it('a consulta exclui linhas acima dos tetos', async () => {
    const { fastify, calls } = fakeFastify([['FROM meals', []]])
    await getSummary(fastify, USER, '2026-10-21', '2026-10-27')
    const q = calls[0]
    expect(q.sql).toContain('total_calories <=')
    expect(q.sql).toContain('total_protein <=')
    expect(q.params).toContain(MEAL_LIMITS.calories)
    expect(q.params).toContain(MEAL_LIMITS.fat)
  })
})

describe('getSummary — refeições do plano concluídas (S9)', () => {
  it('soma diet_meals pela data local de completed_at, com o fuso do cliente', async () => {
    const { fastify, calls } = fakeFastify([['FROM meals', []]])
    await getSummary(fastify, USER, '2026-10-21', '2026-10-27', { tzOffsetMinutes: -180 })
    const q = calls[0]
    expect(q.sql).toContain('FROM diet_meals')
    expect(q.sql).toContain('completed_at')
    expect(q.params).toContain(-180)
    expect(q.params.filter((p) => p === USER)).toHaveLength(2)
  })

  it('cliente antigo, sem fuso: agrupa por UTC (offset 0)', async () => {
    const { fastify, calls } = fakeFastify([['FROM meals', []]])
    await getSummary(fastify, USER, '2026-10-21', '2026-10-27')
    expect(calls[0].params).toContain(0)
    expect(calls[0].params).toContain(true)
  })

  it('includePlanMeals: false desliga o ramo do plano (contexto do coach, "só diário")', async () => {
    const { fastify, calls } = fakeFastify([['FROM meals', []]])
    await getSummary(fastify, USER, '2026-10-21', '2026-10-27', { includePlanMeals: false })
    expect(calls[0].params).toContain(false)
  })
})

describe('listMeals — peso do registro (coach antenado, 04/11)', () => {
  it('devolve weightGrams somado dos itens, null sem dado', async () => {
    const row = {
      id: MEAL,
      name: 'Carne suína grelhada',
      meal_type: 'dinner',
      total_calories: '420',
      total_protein: '38',
      total_carbs: '0',
      total_fat: '29',
      total_fiber: null,
      logged_at: '2026-11-03 23:14:00+00',
    }
    const { fastify, calls } = fakeFastify([
      [
        'FROM meals',
        [
          { ...row, weight_grams: '180' },
          { ...row, id: 'x', weight_grams: null },
        ],
      ],
    ])
    const meals = await listMeals(fastify, USER, '2026-11-03')
    expect(meals[0].weightGrams).toBe(180)
    expect(meals[1].weightGrams).toBeNull()
    expect(calls[0].sql).toContain('meal_items')
  })
})

describe('dúvida do scanner gravada no registro (05/11, S3)', () => {
  const scan = { confidence: 0.45, alternatives: ['Salmão grelhado', 'Truta'] }
  const inserted = ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-11-05 12:00:00+00' }]] as [
    string,
    unknown[],
  ]

  it('com a migração 025: marca o item como do scanner, com confiança e alternativas', async () => {
    const { fastify, calls } = fakeFastify([
      ['ai_confidence', [{ n: 2 }]],
      [COLS, [{ n: 2 }]],
      inserted,
    ])
    await addMeal(fastify, USER, { ...body, scan })
    const upd = calls.find((c) => c.sql.includes('UPDATE meal_items'))
    expect(upd?.sql).toContain("source = 'ai_vision'")
    expect(upd?.params).toEqual(expect.arrayContaining([0.45, ['Salmão grelhado', 'Truta'], MEAL]))
  })

  it('sem a migração 025: grava como antes, sem erro', async () => {
    const { fastify, calls } = fakeFastify([
      ['ai_confidence', [{ n: 0 }]],
      [COLS, [{ n: 2 }]],
      inserted,
    ])
    await addMeal(fastify, USER, { ...body, scan })
    expect(calls.some((c) => c.sql.includes('UPDATE meal_items'))).toBe(false)
  })

  it('registro manual (sem scan) não consulta nem marca nada', async () => {
    const { fastify, calls } = fakeFastify([[COLS, [{ n: 2 }]], inserted])
    await addMeal(fastify, USER, body)
    expect(calls.some((c) => c.sql.includes('ai_confidence'))).toBe(false)
  })

  it('listMeals devolve a dúvida; sem dado, scan null', async () => {
    const row = {
      id: MEAL,
      name: 'Carne suína',
      meal_type: 'dinner',
      total_calories: '420',
      total_protein: '38',
      total_carbs: '0',
      total_fat: '29',
      total_fiber: null,
      logged_at: '2026-11-05 23:00:00+00',
    }
    const { fastify } = fakeFastify([
      [
        'FROM meals',
        [
          { ...row, ai_confidence: '0.45', ai_alternatives: '["Salmão grelhado"]' },
          { ...row, id: 'x', ai_confidence: null, ai_alternatives: null },
        ],
      ],
    ])
    const meals = await listMeals(fastify, USER, '2026-11-05')
    expect(meals[0].scan).toEqual({ confidence: 0.45, alternatives: ['Salmão grelhado'] })
    expect(meals[1].scan).toBeNull()
  })

  it('schema: no máximo 2 alternativas e confiança entre 0 e 1', () => {
    const ok = { ...body, scan }
    expect(addMealBodySchema.safeParse(ok).success).toBe(true)
    expect(
      addMealBodySchema.safeParse({ ...body, scan: { ...scan, alternatives: ['a', 'b', 'c'] } })
        .success,
    ).toBe(false)
    expect(
      addMealBodySchema.safeParse({ ...body, scan: { ...scan, confidence: 1.5 } }).success,
    ).toBe(false)
  })

  it('PATCH não aceita scan: a edição troca o item e a dúvida some', () => {
    const parsed = updateMealBodySchema.parse({ ...body, scan })
    expect(parsed).not.toHaveProperty('scan')
  })
})

describe('estimativa original da IA gravada no item (medição do scanner)', () => {
  const aiEstimate = { weightGrams: 320, calories: 410 }
  const inserted = ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-12-09 12:00:00+00' }]] as [
    string,
    unknown[],
  ]
  const patched = [
    'UPDATE meals',
    [{ id: MEAL, logged_at: '2026-12-09 12:00:00+00', meal_type: 'lunch' }],
  ] as [string, unknown[]]

  it('addMeal com aiEstimate e colunas presentes grava ai_weight_grams, ai_calories e source ai_vision', async () => {
    const { fastify, calls } = fakeFastify([
      ['ai_weight_grams', [{ n: 2 }]],
      [COLS, [{ n: 2 }]],
      inserted,
    ])
    await addMeal(fastify, USER, { ...body, aiEstimate })
    const upd = calls.find((c) => c.sql.includes('UPDATE meal_items'))
    expect(upd?.sql).toContain('ai_weight_grams')
    expect(upd?.sql).toContain('ai_calories')
    expect(upd?.sql).toContain("'ai_vision'")
    expect(upd?.params).toEqual(expect.arrayContaining([320, 410, MEAL]))
  })

  it('addMeal com aiEstimate e sem colunas grava como antes', async () => {
    const { fastify, calls } = fakeFastify([
      ['ai_weight_grams', [{ n: 0 }]],
      [COLS, [{ n: 2 }]],
      inserted,
    ])
    await addMeal(fastify, USER, { ...body, aiEstimate })
    const writes = calls.filter((c) => !c.sql.includes(COLS))
    expect(writes.some((c) => c.sql.includes('ai_weight_grams'))).toBe(false)
    expect(calls.some((c) => c.sql.includes('UPDATE meal_items'))).toBe(false)
  })

  it('addMeal sem aiEstimate (app antigo) não toca nas colunas', async () => {
    const { fastify, calls } = fakeFastify([[COLS, [{ n: 2 }]], inserted])
    await addMeal(fastify, USER, body)
    expect(calls.some((c) => c.sql.includes('UPDATE meal_items'))).toBe(false)
  })

  it('updateMeal preserva ai_weight_grams e ai_calories do item anterior', async () => {
    const { fastify, calls } = fakeFastify([
      [
        'SELECT quantity_g',
        [{ quantity_g: '300', ai_weight_grams: '320.0', ai_calories: '410.0' }],
      ],
      [COLS, [{ n: 2 }]],
      patched,
    ])
    await updateMeal(fastify, USER, MEAL, body)
    const iDelete = calls.findIndex((c) => c.sql.includes('DELETE FROM meal_items'))
    const iUpd = calls.findIndex((c) => c.sql.includes('UPDATE meal_items'))
    expect(iUpd).toBeGreaterThan(iDelete)
    expect(calls[iUpd].sql).toContain('ai_weight_grams')
    expect(calls[iUpd].params).toEqual(expect.arrayContaining([320, 410, MEAL]))
  })

  it('updateMeal sem estimativa anterior não grava zeros', async () => {
    const { fastify, calls } = fakeFastify([
      ['SELECT quantity_g', [{ quantity_g: '300', ai_weight_grams: null, ai_calories: null }]],
      [COLS, [{ n: 2 }]],
      patched,
    ])
    await updateMeal(fastify, USER, MEAL, body)
    expect(calls.some((c) => c.sql.includes('UPDATE meal_items'))).toBe(false)
    const ins = calls.find((c) => c.sql.includes('INSERT INTO meal_items'))
    expect(ins?.params).not.toContain(0)
  })

  it('updateMeal sem as colunas (migração 036 ausente) edita como antes', async () => {
    const { fastify, calls } = fakeFastify([
      ['SELECT quantity_g', [{ quantity_g: '300', ai_weight_grams: null, ai_calories: null }]],
      [COLS, [{ n: 0 }]],
      patched,
    ])
    await updateMeal(fastify, USER, MEAL, body)
    expect(calls.some((c) => c.sql.includes('UPDATE meal_items'))).toBe(false)
  })

  it('schema: aiEstimate é opcional e limitado; PATCH não aceita', () => {
    expect(addMealBodySchema.safeParse(body).success).toBe(true)
    expect(addMealBodySchema.safeParse({ ...body, aiEstimate }).success).toBe(true)
    // Inválida é descartada (não rejeita o corpo): telemetria não bloqueia o registro.
    for (const bad of [
      { weightGrams: 0, calories: 1 },
      { weightGrams: 1, calories: -1 },
      { weightGrams: 1, calories: 150000 },
    ]) {
      const r = addMealBodySchema.safeParse({ ...body, aiEstimate: bad })
      expect(r.success).toBe(true)
      expect(r.data?.aiEstimate).toBeUndefined()
    }
    expect(updateMealBodySchema.parse({ ...body, aiEstimate })).not.toHaveProperty('aiEstimate')
  })
})

describe('addMeal — Idempotency-Key (C4)', () => {
  const KEY = 'card-0123456789abcdef'
  const KEY_COL = "column_name = 'idempotency_key'"

  it('com a migration 030: grava a chave e não duplica no conflito', async () => {
    const { fastify, calls } = fakeFastify([
      [KEY_COL, [{ present: true }]],
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-11-26 12:00:00+00' }]],
    ])
    await addMeal(fastify, USER, body, KEY)
    const insert = calls.find((c) => c.sql.includes('INSERT INTO meals'))
    expect(insert?.sql).toContain('idempotency_key')
    expect(insert?.sql).toContain('ON CONFLICT')
    expect(insert?.params).toContain(KEY)
  })

  it('chave repetida: devolve a refeição já gravada, sem inserir o item de novo', async () => {
    const existing = {
      id: MEAL,
      name: 'Arroz',
      meal_type: 'afternoon_snack',
      total_calories: '200.00',
      total_protein: '4.00',
      total_carbs: '44.00',
      total_fat: '1.00',
      total_fiber: null,
      logged_at: '2026-11-26 12:00:00+00',
    }
    const { fastify, calls } = fakeFastify([
      [KEY_COL, [{ present: true }]],
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', []],
      ['idempotency_key = ', [existing]],
    ])
    const meal = await addMeal(fastify, USER, { ...body, mealType: 'snack' }, KEY)
    expect(meal).toEqual({
      id: MEAL,
      name: 'Arroz',
      calories: 200,
      protein: 4,
      carbs: 44,
      fat: 1,
      fiber: null,
      loggedAt: '2026-11-26 12:00:00+00',
      mealType: 'snack',
    })
    expect(calls.some((c) => c.sql.includes('INSERT INTO meal_items'))).toBe(false)
    const lookup = calls.find((c) => c.sql.includes('idempotency_key = '))
    expect(lookup?.params).toEqual(expect.arrayContaining([USER, KEY]))
  })

  it('sem a migration 030: ignora a chave e grava como antes', async () => {
    const { fastify, calls } = fakeFastify([
      [KEY_COL, [{ present: false }]],
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-11-26 12:00:00+00' }]],
    ])
    await addMeal(fastify, USER, body, KEY)
    const insert = calls.find((c) => c.sql.includes('INSERT INTO meals'))
    expect(insert?.sql).not.toContain('idempotency_key')
  })

  it('sem chave: nem consulta a coluna (cliente antigo, mesmas queries de hoje)', async () => {
    const { fastify, calls } = fakeFastify([
      [COLS, [{ n: 2 }]],
      ['INSERT INTO meals', [{ id: MEAL, logged_at: '2026-11-26 12:00:00+00' }]],
    ])
    await addMeal(fastify, USER, body)
    expect(calls.some((c) => c.sql.includes('idempotency_key'))).toBe(false)
  })

  it('chave malformada → 400 INVALID_IDEMPOTENCY_KEY', async () => {
    const { fastify } = fakeFastify([])
    await expect(addMeal(fastify, USER, body, 'curta')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_IDEMPOTENCY_KEY',
    })
  })
})
