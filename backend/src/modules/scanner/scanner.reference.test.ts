import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import {
  __resetReferenceFoodsCache,
  loadReferenceFoods,
  nutritionFor,
} from './scanner.reference.js'

const ROW = {
  scanner_key: 'arroz_cozido',
  name: 'Arroz cozido',
  calories: '128',
  protein_g: '2.5',
  carbs_g: '28.1',
  fat_g: '0.2',
  fiber_g: '1.6',
  serving_label: 'colher de servir',
  serving_size_g: 45,
}
const COLS = ['information_schema', [{ n: 1 }]] as [string, unknown[]]

beforeEach(() => {
  __resetReferenceFoodsCache()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('loadReferenceFoods', () => {
  it('sem coluna scanner_key → lista vazia, sem erro', async () => {
    const { fastify, calls } = fakeFastify([['information_schema', [{ n: 0 }]]])
    const r = await loadReferenceFoods(fastify)
    expect(r).toEqual({ foods: [], fingerprint: '' })
    expect(calls.some((c) => c.sql.includes('FROM foods'))).toBe(false)
  })

  it('o "sem coluna" expira após 10 min e a migration aplicada é detectada', async () => {
    let n = 0
    const { fastify } = fakeFastify([
      ['information_schema', () => [{ n }]],
      ['FROM foods', [ROW]],
    ])
    expect((await loadReferenceFoods(fastify)).foods).toHaveLength(0)
    n = 1
    expect((await loadReferenceFoods(fastify)).foods).toHaveLength(0)
    vi.setSystemTime(Date.now() + 600_001)
    expect((await loadReferenceFoods(fastify)).foods).toHaveLength(1)
  })

  it('converte NUMERIC em número e monta a porção caseira', async () => {
    const { fastify } = fakeFastify([COLS, ['FROM foods', [ROW]]])
    const { foods, fingerprint } = await loadReferenceFoods(fastify)
    expect(foods).toEqual([
      {
        key: 'arroz_cozido',
        name: 'Arroz cozido',
        per100g: { calories: 128, protein: 2.5, carbs: 28.1, fat: 0.2, fiber: 1.6 },
        household: { label: 'colher de servir', grams: 45 },
      },
    ])
    expect(fingerprint).toMatch(/^[0-9a-f]{12}$/)
  })

  it('porção ausente ou inválida → household null', async () => {
    const rows = [
      { ...ROW, scanner_key: 'a', serving_label: null, serving_size_g: null },
      { ...ROW, scanner_key: 'b', serving_label: 'fatia', serving_size_g: 0 },
    ]
    const { fastify } = fakeFastify([COLS, ['FROM foods', rows]])
    const { foods } = await loadReferenceFoods(fastify)
    expect(foods.map((f) => f.household)).toEqual([null, null])
  })

  it('linha com nutriente nulo é ignorada', async () => {
    const rows = [
      { ...ROW, fiber_g: null },
      { ...ROW, scanner_key: 'ok' },
    ]
    const { fastify } = fakeFastify([COLS, ['FROM foods', rows]])
    const { foods } = await loadReferenceFoods(fastify)
    expect(foods.map((f) => f.key)).toEqual(['ok'])
  })

  it('erro na consulta → lista vazia e log warn', async () => {
    const { fastify, logs } = fakeFastify([COLS, ['FROM foods', new Error('boom')]])
    const r = await loadReferenceFoods(fastify)
    expect(r).toEqual({ foods: [], fingerprint: '' })
    expect(logs.some((l) => l.level === 'warn')).toBe(true)
  })

  it('segunda chamada em 10 min não consulta o banco', async () => {
    const { fastify, calls } = fakeFastify([COLS, ['FROM foods', [ROW]]])
    await loadReferenceFoods(fastify)
    const before = calls.length
    vi.setSystemTime(Date.now() + 599_000)
    await loadReferenceFoods(fastify)
    expect(calls.length).toBe(before)
  })

  it('erro depois de uma carga boa mantém a lista anterior', async () => {
    let fail = false
    const { fastify } = fakeFastify([
      COLS,
      [
        'FROM foods',
        () => {
          if (fail) throw new Error('boom')
          return [ROW]
        },
      ],
    ])
    const first = await loadReferenceFoods(fastify)
    fail = true
    vi.setSystemTime(Date.now() + 600_001)
    const second = await loadReferenceFoods(fastify)
    expect(second.foods).toEqual(first.foods)
    expect(second.fingerprint).toBe(first.fingerprint)
  })

  it('após erro recua: não consulta de novo antes de 30 s, e consulta depois', async () => {
    let fail = true
    const { fastify, calls } = fakeFastify([
      COLS,
      [
        'FROM foods',
        () => {
          if (fail) throw new Error('boom')
          return [ROW]
        },
      ],
    ])
    expect((await loadReferenceFoods(fastify)).foods).toEqual([])
    const before = calls.length
    fail = false
    vi.setSystemTime(Date.now() + 29_000)
    expect((await loadReferenceFoods(fastify)).foods).toEqual([])
    expect(calls.length).toBe(before)
    vi.setSystemTime(Date.now() + 2_000)
    expect((await loadReferenceFoods(fastify)).foods).toHaveLength(1)
  })

  it('fingerprint muda quando um valor muda', async () => {
    const a = fakeFastify([COLS, ['FROM foods', [ROW]]])
    const fa = (await loadReferenceFoods(a.fastify)).fingerprint
    __resetReferenceFoodsCache()
    const b = fakeFastify([COLS, ['FROM foods', [{ ...ROW, calories: '129' }]]])
    const fb = (await loadReferenceFoods(b.fastify)).fingerprint
    expect(fa).not.toBe(fb)
  })
})

describe('nutritionFor', () => {
  it('escala por peso', () => {
    const food = {
      key: 'k',
      name: 'n',
      per100g: { calories: 128, protein: 2, carbs: 20, fat: 1, fiber: 4 },
      household: null,
    }
    expect(nutritionFor(food, 250)).toEqual({
      calories: 320,
      protein: 5,
      carbs: 50,
      fat: 2.5,
      fiber: 10,
    })
  })
})
