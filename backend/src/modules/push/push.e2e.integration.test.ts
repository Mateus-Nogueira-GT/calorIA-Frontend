import { randomUUID } from 'node:crypto'
import fastifyJwt from '@fastify/jwt'
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify'
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../shared/errors.js'
import { pushContract } from '../../shared/testing/push-contract.js'
import {
  createPushUser,
  pushTestDb,
  pushTestUrl,
  resetPushSchema,
} from '../../shared/testing/push-schema.js'
import type { ExpoMessage, PushClient } from './push.client.js'
import pushRoutes from './push.routes.js'
import { type TickConfig, runReengagementTick } from './reengagement.service.js'
import { addDays } from './zoned-time.js'

/**
 * Integração I: o caminho inteiro com o mesmo contrato que o app usa.
 * Aparelho registrado pela rota (fixture do app) → tick em dry-run → tick real
 * com payload do contrato → toque (POST /push/opened) → logout (DELETE) para
 * de receber. Postgres real, cliente Expo falso, relógio controlado.
 */
vi.setConfig({ testTimeout: 120_000 })
;(pushTestUrl ? describe : describe.skip)('push / ponta a ponta (rotas + tick)', () => {
  const db = pushTestDb(8)
  let app: FastifyInstance
  const silent = { info: () => {}, warn: () => {}, error: () => {} }
  const register = pushContract<{ token: string; platform: string; timezone: string }>(
    'device-register.request.json',
  )
  const del = pushContract<{ path: string; status: number }>('device-delete.json')
  const payloads = pushContract<{
    android_channel_id: string
    known: { data: Record<string, unknown> }[]
  }>('notification-payloads.json')
  const auth = (sub: string) => ({ authorization: `Bearer ${app.jwt.sign({ sub })}` })

  beforeAll(async () => {
    await resetPushSchema(db)
    app = Fastify().withTypeProvider<ZodTypeProvider>()
    app.setValidatorCompiler(validatorCompiler)
    app.setSerializerCompiler(serializerCompiler)
    await app.register(fastifyJwt, { secret: 'test-secret' })
    app.decorate('db', db)
    app.setErrorHandler((error: FastifyError, _request, reply) => {
      if (error instanceof AppError)
        return reply.status(error.statusCode).send({ error: error.code, message: error.message })
      return reply.status(500).send({ error: 'ERR', message: error.message })
    })
    await app.register(pushRoutes, { prefix: '/push' })
    await app.ready()
  })
  afterAll(async () => {
    await app.close()
    await db.end()
  })

  function fakeClient() {
    const messages: ExpoMessage[] = []
    const client: PushClient = {
      async send(batch) {
        messages.push(...batch)
        return batch.map(() => ({ status: 'ok' as const, id: randomUUID() }))
      },
      async getReceipts() {
        return {}
      },
    }
    return { client, messages }
  }

  async function ticks(client: PushClient, fromIso: string, toIso: string, dryRun: boolean) {
    const config: TickConfig = {
      enabled: true,
      dryRun,
      allowlist: null,
      maxSends: 500,
      maxLookbackMinutes: 30,
    }
    for (let t = new Date(fromIso).getTime(); t <= new Date(toIso).getTime(); t += 15 * 60_000) {
      let now = t
      await runReengagementTick({
        db,
        log: silent,
        client,
        config,
        now: () => new Date(now),
        sleep: async (ms) => {
          now += ms
        },
      })
    }
  }

  const last = '2026-11-20' // sexta

  /** Parado desde `last`: registra com frequência (5 dias seguidos) e sequência 6. */
  async function stalled(id: string) {
    await createPushUser(db, id)
    for (let i = 0; i < 5; i++)
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES (${id}, 'lunch', ${addDays(last, -i)})`
    await db`UPDATE streaks SET current_streak = 6, last_active_date = ${last} WHERE user_id = ${id}`
  }

  it('registro pela rota → dry-run → envio real no contrato → toque → logout para de receber', async () => {
    const me = randomUUID()
    await stalled(me)

    // 1. O app registra o aparelho com o corpo do contrato.
    const reg = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(me),
      payload: register,
    })
    expect(reg.statusCode).toBe(204)
    // O app foi aberto pela última vez no dia do registro (sem R5).
    await db`UPDATE push_devices SET last_seen_at = ${`${last}T23:00:00Z`}`
    // Entrou no episódio no dia 0, como no regime normal.
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${me}, ${last}, 0)`

    // 2. Dry-run no dia 1 (sábado, 08h–14h SP): grava, não chama o Expo.
    const dry = fakeClient()
    await ticks(dry.client, '2026-11-21T11:00:00Z', '2026-11-21T17:00:00Z', true)
    expect(dry.messages).toHaveLength(0)
    const dryRows = await db`SELECT step, status FROM push_sends WHERE user_id = ${me}`
    expect(dryRows).toEqual([{ step: 1, status: 'dry_run' }])

    // 3. Mesmo dia com envio real (sem o dry-run anterior, que contaria como feito).
    await db`TRUNCATE push_sends, push_tick_state`
    const real = fakeClient()
    await ticks(real.client, '2026-11-21T11:00:00Z', '2026-11-21T17:00:00Z', false)
    expect(real.messages).toHaveLength(1)
    const [msg] = real.messages
    const [row] = await db`SELECT id, status FROM push_sends WHERE user_id = ${me}`
    expect(row.status).toBe('sent')
    expect(msg.to).toBe(register.token)
    expect(msg.channelId).toBe(payloads.android_channel_id)
    const expected = payloads.known.find((k) => k.data.step === 1)?.data
    expect(msg.data).toEqual({ ...expected, send_id: row.id })

    // 4. O toque chega com o send_id do payload.
    const open = await app.inject({
      method: 'POST',
      url: '/push/opened',
      headers: auth(me),
      payload: { send_id: msg.data.send_id },
    })
    expect(open.statusCode).toBe(204)
    const [opened] = await db`SELECT opened_at FROM push_sends WHERE id = ${row.id}`
    expect(opened.opened_at).not.toBeNull()

    // 5. Logout apaga o aparelho: o dia 2 (domingo, 19h SP) não sai para ele.
    // Controle: outra conta no mesmo estado, que não saiu, recebe o dia 2.
    const control = randomUUID()
    await stalled(control)
    const controlToken = 'ExponentPushToken[controle-ponta-a-ponta]'
    const regControl = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(control),
      payload: { ...register, token: controlToken },
    })
    expect(regControl.statusCode).toBe(204)
    await db`UPDATE push_devices SET last_seen_at = ${`${last}T23:00:00Z`} WHERE user_id = ${control}`
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${control}, ${last}, 1)`

    const out = await app.inject({ method: 'DELETE', url: del.path, headers: auth(me) })
    expect(out.statusCode).toBe(del.status)
    const after = fakeClient()
    await ticks(after.client, '2026-11-22T21:00:00Z', '2026-11-23T00:00:00Z', false)
    expect(after.messages.map((m) => [m.to, m.data.step])).toEqual([[controlToken, 2]])
  })
})
