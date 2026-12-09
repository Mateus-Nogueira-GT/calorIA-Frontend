import { beforeEach, describe, expect, it } from 'vitest'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import {
  __resetMealAiEstimateColumnsCache,
  hasMealAiEstimateColumns,
} from './meal-ai-estimate-columns.js'

const Q = 'information_schema.columns'

describe('hasMealAiEstimateColumns (tolerância à migration 036)', () => {
  beforeEach(() => __resetMealAiEstimateColumnsCache())

  it('as 2 colunas existem → true', async () => {
    const { fastify } = fakeFastify([[Q, [{ n: 2 }]]])
    expect(await hasMealAiEstimateColumns(fastify)).toBe(true)
  })

  it('migration ausente ou pela metade → false', async () => {
    expect(await hasMealAiEstimateColumns(fakeFastify([[Q, [{ n: 0 }]]]).fastify)).toBe(false)
    expect(await hasMealAiEstimateColumns(fakeFastify([[Q, [{ n: 1 }]]]).fastify)).toBe(false)
  })

  it('depois de true, não consulta de novo', async () => {
    const { fastify, calls } = fakeFastify([[Q, [{ n: 2 }]]])
    await hasMealAiEstimateColumns(fastify)
    await hasMealAiEstimateColumns(fastify)
    expect(calls.filter((c) => c.sql.includes(Q))).toHaveLength(1)
  })

  it('depois de false, consulta de novo (a migration pode ter rodado no meio)', async () => {
    const { fastify, calls } = fakeFastify([[Q, [{ n: 0 }]]])
    await hasMealAiEstimateColumns(fastify)
    await hasMealAiEstimateColumns(fastify)
    expect(calls.filter((c) => c.sql.includes(Q))).toHaveLength(2)
  })
})
