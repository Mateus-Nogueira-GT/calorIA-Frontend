import fastifyJwt from '@fastify/jwt'
import Fastify, { type FastifyError } from 'fastify'
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../shared/env.js'
import { AppError } from '../../shared/errors.js'
import { type DbRoute, fakeFastify } from '../../shared/testing/fake-fastify.js'

const { notifyReferrer, redeemReferral } = vi.hoisted(() => ({
  notifyReferrer: vi.fn(async (_f: unknown, _p: unknown) => {}),
  redeemReferral: vi.fn(),
}))
vi.mock('./referral-notify.js', () => ({ notifyReferrer }))
vi.mock('./referrals.service.js', async (orig) => ({
  ...(await orig<typeof import('./referrals.service.js')>()),
  redeemReferral,
}))

const { default: referralsRoutes } = await import('./referrals.routes.js')

const USER = '11111111-1111-4111-8111-111111111111'
const REFERRER = '33333333-3333-4333-8333-333333333333'

async function build(routes: DbRoute[] = []) {
  const fake = fakeFastify(routes)
  const logs: string[] = []
  const app = Fastify({
    logger: { level: 'error', stream: { write: (l: string) => logs.push(l) } },
  }).withTypeProvider<ZodTypeProvider>()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  const rate: Record<string, unknown> = {}
  app.addHook('onRoute', (r) => {
    rate[`${r.method} ${r.url}`] = (r.config as { rateLimit?: unknown } | undefined)?.rateLimit
  })
  await app.register(fastifyJwt, { secret: 'test-secret' })
  app.decorate('db', fake.fastify.db)
  app.setErrorHandler((error: FastifyError, _req, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send({ error: error.code })
    return reply.status(error.statusCode ?? 500).send({ error: error.code ?? 'ERR' })
  })
  await app.register(referralsRoutes, { prefix: '/referrals' })
  await app.ready()
  const auth = { authorization: `Bearer ${app.jwt.sign({ sub: USER })}` }
  return { app, fake, auth, rate, logs }
}

const was = env.REFERRALS_ENABLED
beforeEach(() => {
  env.REFERRALS_ENABLED = true
  notifyReferrer.mockClear()
  redeemReferral.mockReset()
})
afterEach(() => {
  env.REFERRALS_ENABLED = was
})

describe('referrals routes', () => {
  it('config responde sem login, mesmo com a chave desligada', async () => {
    env.REFERRALS_ENABLED = false
    const { app } = await build()
    const res = await app.inject({ method: 'GET', url: '/referrals/config' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ enabled: false, rewardCredits: 15 })
    await app.close()
  })

  it('me, check e redeem exigem JWT', async () => {
    const { app } = await build()
    for (const [method, url] of [
      ['GET', '/referrals/me'],
      ['POST', '/referrals/check'],
      ['POST', '/referrals/redeem'],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        payload: method === 'POST' ? { code: 'ABC234' } : undefined,
      })
      expect(res.statusCode).toBe(401)
    }
    await app.close()
  })

  it('com a chave desligada, me, check e redeem dão 404', async () => {
    env.REFERRALS_ENABLED = false
    const { app, auth } = await build()
    for (const [method, url] of [
      ['GET', '/referrals/me'],
      ['POST', '/referrals/check'],
      ['POST', '/referrals/redeem'],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: auth,
        payload: method === 'POST' ? { code: 'ABC234' } : undefined,
      })
      expect(res.statusCode).toBe(404)
    }
    await app.close()
  })

  it('code com mais de 32 caracteres → 400; rate limit 10/min em check e redeem', async () => {
    const { app, auth, rate } = await build()
    for (const url of ['/referrals/check', '/referrals/redeem']) {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth,
        payload: { code: 'A'.repeat(33) },
      })
      expect(res.statusCode).toBe(400)
    }
    expect(rate['POST /referrals/check']).toEqual({ max: 10, timeWindow: '1 minute' })
    expect(rate['POST /referrals/redeem']).toEqual({ max: 10, timeWindow: '1 minute' })
    await app.close()
  })

  it('me cria o código de quem nunca abriu e devolve url, texto e resumo', async () => {
    let created = false
    const { app, auth, fake } = await build([
      [
        'FROM referral_codes',
        () => (created ? [{ user_id: USER, code: 'ABC234', disabled_at: null }] : []),
      ],
      [
        'INSERT INTO referral_codes',
        () => {
          created = true
          return []
        },
      ],
      ['count(*)::int AS n', [{ n: 3 }]],
      ['AS joined', [{ joined: 5, rewarded: 4 }]],
      [
        'ORDER BY r.created_at DESC',
        [
          {
            full_name: '  Ana Souza ',
            created_at: new Date('2026-12-01T10:00:00Z'),
            referrer_rewarded: true,
          },
          {
            full_name: null,
            created_at: new Date('2026-11-01T10:00:00Z'),
            referrer_rewarded: false,
          },
        ],
      ],
    ])
    const res = await app.inject({ method: 'GET', url: '/referrals/me', headers: auth })
    expect(res.statusCode).toBe(200)
    expect(fake.calls.some((c) => c.sql.includes('INSERT INTO referral_codes'))).toBe(true)
    const body = res.json()
    expect(body).toMatchObject({
      code: 'ABC234',
      url: `${env.REFERRAL_PUBLIC_URL}?c=ABC234`,
      monthlyCap: 20,
      rewardedThisMonth: 3,
      totals: { joined: 5, rewarded: 4, earnedCredits: 60 },
    })
    expect(body.shareText).toContain('ABC234')
    expect(body.referrals).toEqual([
      { firstName: 'Ana', createdAt: '2026-12-01T10:00:00.000Z', rewarded: true },
      { firstName: null, createdAt: '2026-11-01T10:00:00.000Z', rewarded: false },
    ])
    await app.close()
  })

  const redeemRows: DbRoute[] = [
    ['FROM referrals r', [{ referrer_id: REFERRER, full_name: 'Maria Silva' }]],
  ]
  const result = { grant_units: 75, balance_units: 75, available_units: 75 }

  it('redeem com granted e referrer_rewarded avisa quem indicou uma vez', async () => {
    redeemReferral.mockResolvedValue({ ...result, granted: true, referrer_rewarded: true })
    const { app, auth } = await build(redeemRows)
    const res = await app.inject({
      method: 'POST',
      url: '/referrals/redeem',
      headers: auth,
      payload: { code: 'abc234' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().granted).toBe(true)
    await vi.waitFor(() => expect(notifyReferrer).toHaveBeenCalledTimes(1))
    expect(notifyReferrer.mock.calls[0][1]).toEqual({
      referrerId: REFERRER,
      referredId: USER,
      referredName: 'Maria Silva',
    })
    await app.close()
  })

  it.each([
    { granted: true, referrer_rewarded: false },
    { granted: false, referrer_rewarded: true },
  ])('redeem com %o não avisa', async (flags) => {
    redeemReferral.mockResolvedValue({ ...result, ...flags })
    const { app, auth } = await build(redeemRows)
    const res = await app.inject({
      method: 'POST',
      url: '/referrals/redeem',
      headers: auth,
      payload: { code: 'ABC234' },
    })
    expect(res.statusCode).toBe(200)
    await new Promise((r) => setTimeout(r, 20))
    expect(notifyReferrer).not.toHaveBeenCalled()
    await app.close()
  })

  it('falha ao avisar não derruba o resgate', async () => {
    redeemReferral.mockResolvedValue({ ...result, granted: true, referrer_rewarded: true })
    const { app, auth, logs } = await build([['FROM referrals r', new Error('db')]])
    const res = await app.inject({
      method: 'POST',
      url: '/referrals/redeem',
      headers: auth,
      payload: { code: 'ABC234' },
    })
    expect(res.statusCode).toBe(200)
    await vi.waitFor(() =>
      expect(logs.some((l) => l.includes('Referral notify failed'))).toBe(true),
    )
    await app.close()
  })
})
