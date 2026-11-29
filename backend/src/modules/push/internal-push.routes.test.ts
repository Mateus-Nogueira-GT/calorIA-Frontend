import Fastify from 'fastify'
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { describe, expect, it } from 'vitest'
import internalPushRoutes, { cronAuthorized } from './internal-push.routes.js'

const SECRET = 'segredo-do-cron-com-32-caracteres!!'

async function build(cronSecret: string | undefined) {
  const calls: string[] = []
  const app = Fastify().withTypeProvider<ZodTypeProvider>()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  await app.register(internalPushRoutes, {
    prefix: '/internal/push',
    cronSecret,
    tick: async () => {
      calls.push('tick')
      return {
        status: 'ok',
        evaluated: 1,
        enrolled: 0,
        skipped: 0,
        planned: 0,
        sent: 0,
        dryRun: 0,
        failed: 0,
        cancelled: 0,
      }
    },
    receipts: async () => {
      calls.push('receipts')
      return { checked: 0, disabled: 0 }
    },
  })
  await app.ready()
  return { app, calls }
}

const routes = ['/internal/push/reengagement/tick', '/internal/push/receipts']

describe('rotas internas do push (CRON_SECRET)', () => {
  it('com o segredo certo, roda o serviço', async () => {
    const { app, calls } = await build(SECRET)
    for (const url of routes) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { authorization: `Bearer ${SECRET}` },
      })
      expect(res.statusCode).toBe(200)
    }
    expect(calls).toEqual(['tick', 'receipts'])
    const res = await app.inject({
      method: 'POST',
      url: routes[0],
      headers: { authorization: `Bearer ${SECRET}` },
    })
    expect(res.json()).toMatchObject({ status: 'ok', evaluated: 1 })
    await app.close()
  })

  it.each([
    ['sem header', undefined],
    ['segredo errado', `Bearer ${SECRET}x`],
    ['prefixo do segredo', `Bearer ${SECRET.slice(0, 10)}`],
    ['sem Bearer', SECRET],
    ['Bearer vazio', 'Bearer '],
  ])('%s → 401 e o serviço não roda', async (_n, authorization) => {
    const { app, calls } = await build(SECRET)
    for (const url of routes) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: authorization === undefined ? {} : { authorization },
      })
      expect(res.statusCode).toBe(401)
      expect(res.json().error).toBe('UNAUTHORIZED')
    }
    expect(calls).toEqual([])
    await app.close()
  })

  it('sem CRON_SECRET configurado → sempre 401', async () => {
    const { app, calls } = await build(undefined)
    for (const authorization of ['Bearer undefined', 'Bearer ', 'Bearer null']) {
      const res = await app.inject({ method: 'POST', url: routes[0], headers: { authorization } })
      expect(res.statusCode).toBe(401)
    }
    expect(calls).toEqual([])
    await app.close()
  })

  it('POST do agendador com content-type JSON e corpo vazio é aceito', async () => {
    const { app } = await build(SECRET)
    const res = await app.inject({
      method: 'POST',
      url: routes[0],
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      payload: '',
    })
    expect(res.statusCode).toBe(200)
    await app.close()
  })

  it('só POST', async () => {
    const { app } = await build(SECRET)
    const res = await app.inject({
      method: 'GET',
      url: routes[0],
      headers: { authorization: `Bearer ${SECRET}` },
    })
    expect(res.statusCode).toBe(404)
    await app.close()
  })

  it('cronAuthorized compara em tempo constante (mesmo resultado para tamanhos diferentes)', () => {
    expect(cronAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true)
    expect(cronAuthorized('Bearer a', SECRET)).toBe(false)
    expect(cronAuthorized(`Bearer ${SECRET}`, undefined)).toBe(false)
    expect(cronAuthorized(undefined, SECRET)).toBe(false)
  })
})
