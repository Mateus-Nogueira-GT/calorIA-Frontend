import { randomUUID } from 'node:crypto'
import fastifyJwt from '@fastify/jwt'
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify'
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../../shared/errors.js'
import { pushContract } from '../../shared/testing/push-contract.js'
import {
  createPushUser,
  pushTestDb,
  pushTestUrl,
  resetPushSchema,
} from '../../shared/testing/push-schema.js'
import usersRoutes from '../users/users.routes.js'
import pushRoutes from './push.routes.js'

/** Rotas de aparelho, abertura e perfil contra PostgreSQL real (A2). */
;(pushTestUrl ? describe : describe.skip)('push routes / PostgreSQL real', () => {
  const db = pushTestDb()
  let app: FastifyInstance
  const register = pushContract<Record<string, string>>('device-register.request.json')
  const seen = pushContract<{ token: string; timezone: string }>('device-seen.request.json')
  const del = pushContract<{ method: 'DELETE'; path: string; status: number }>('device-delete.json')
  const opened = pushContract<{ send_id: string }>('opened.request.json')
  const profileResponse = pushContract<Record<string, unknown>>('profile.response.json')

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
      if (error.validation)
        return reply.status(400).send({ error: 'VALIDATION_ERROR', message: error.message })
      return reply.status(500).send({ error: 'ERR', message: error.message })
    })
    await app.register(pushRoutes, { prefix: '/push' })
    await app.register(usersRoutes, { prefix: '/users' })
    await app.ready()
  })
  beforeEach(async () => {
    await db`TRUNCATE push_sends, push_enrollments, push_devices`
  })
  afterAll(async () => {
    await app.close()
    await db.end()
  })

  async function user() {
    const id = randomUUID()
    await createPushUser(db, id)
    return id
  }
  const device = async (token = register.token) => {
    const [row] =
      await db`SELECT user_id, platform, timezone, app_version, last_seen_at, disabled_at
      FROM push_devices WHERE expo_token = ${token}`
    return row
  }

  it('POST /push/devices grava o aparelho (204)', async () => {
    const me = await user()
    const res = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(me),
      payload: register,
    })
    expect(res.statusCode).toBe(204)
    expect(await device()).toMatchObject({
      user_id: me,
      platform: 'ios',
      timezone: 'America/Sao_Paulo',
      app_version: '1.0.2',
      disabled_at: null,
    })
  })

  it('POST /push/devices é upsert: repetir atualiza, outro usuário herda o token (R8)', async () => {
    const a = await user()
    const b = await user()
    await app.inject({ method: 'POST', url: '/push/devices', headers: auth(a), payload: register })
    await db`UPDATE push_devices SET disabled_at = now(), last_seen_at = now() - interval '2 days'`
    const again = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(a),
      payload: { ...register, app_version: '1.0.3', timezone: 'Europe/Lisbon' },
    })
    expect(again.statusCode).toBe(204)
    const row = await device()
    expect(row).toMatchObject({ user_id: a, app_version: '1.0.3', timezone: 'Europe/Lisbon' })
    expect(row.disabled_at).toBeNull()
    expect(Date.now() - row.last_seen_at.getTime()).toBeLessThan(60_000)

    const moved = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(b),
      payload: register,
    })
    expect(moved.statusCode).toBe(204)
    expect((await device()).user_id).toBe(b)
    expect(await db`SELECT 1 FROM push_devices`).toHaveLength(1)
  })

  it('fuso inválido é guardado como America/Sao_Paulo', async () => {
    const me = await user()
    await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth(me),
      payload: { ...register, timezone: 'Nada/Disso' },
    })
    expect((await device()).timezone).toBe('America/Sao_Paulo')
  })

  it('POST /push/devices/seen atualiza last_seen_at e timezone só do próprio aparelho', async () => {
    const me = await user()
    const other = await user()
    await app.inject({ method: 'POST', url: '/push/devices', headers: auth(me), payload: register })
    await db`UPDATE push_devices SET last_seen_at = now() - interval '1 day'`

    const foreign = await app.inject({
      method: 'POST',
      url: '/push/devices/seen',
      headers: auth(other),
      payload: seen,
    })
    expect(foreign.statusCode).toBe(204)
    expect((await device()).timezone).toBe('America/Sao_Paulo')

    const res = await app.inject({
      method: 'POST',
      url: '/push/devices/seen',
      headers: auth(me),
      payload: seen,
    })
    expect(res.statusCode).toBe(204)
    const row = await device()
    expect(row.timezone).toBe('America/Manaus')
    expect(Date.now() - row.last_seen_at.getTime()).toBeLessThan(60_000)
  })

  it('DELETE /push/devices/:token é idempotente e só afeta o próprio usuário', async () => {
    const me = await user()
    const other = await user()
    await app.inject({ method: 'POST', url: '/push/devices', headers: auth(me), payload: register })

    const foreign = await app.inject({ method: del.method, url: del.path, headers: auth(other) })
    expect(foreign.statusCode).toBe(del.status)
    expect(await device()).toBeTruthy()

    for (let i = 0; i < 2; i++) {
      const res = await app.inject({ method: del.method, url: del.path, headers: auth(me) })
      expect(res.statusCode).toBe(del.status)
    }
    expect(await device()).toBeUndefined()
  })

  it('POST /push/opened só aceita send_id do próprio usuário', async () => {
    const me = await user()
    const other = await user()
    await db`INSERT INTO push_sends(id, user_id, kind, episode_date, step, status, sent_at)
      VALUES (${opened.send_id}, ${me}, 'reengagement', '2026-11-20', 1, 'sent', now())`

    const foreign = await app.inject({
      method: 'POST',
      url: '/push/opened',
      headers: auth(other),
      payload: opened,
    })
    expect(foreign.statusCode).toBe(404)
    const missing = await app.inject({
      method: 'POST',
      url: '/push/opened',
      headers: auth(me),
      payload: { send_id: randomUUID() },
    })
    expect(missing.statusCode).toBe(404)

    const res = await app.inject({
      method: 'POST',
      url: '/push/opened',
      headers: auth(me),
      payload: opened,
    })
    expect(res.statusCode).toBe(204)
    const [first] = await db`SELECT opened_at FROM push_sends WHERE id = ${opened.send_id}`
    expect(first.opened_at).toBeInstanceOf(Date)
    // Segundo toque não move a primeira abertura.
    await app.inject({ method: 'POST', url: '/push/opened', headers: auth(me), payload: opened })
    const [second] = await db`SELECT opened_at FROM push_sends WHERE id = ${opened.send_id}`
    expect(second.opened_at.getTime()).toBe(first.opened_at.getTime())
  })

  describe('/users/me com os campos novos', () => {
    const id = profileResponse.id as string

    beforeAll(async () => {
      await createPushUser(db, id, 'Ana')
      await db`UPDATE profiles SET weight_kg = 72.3, goal = 'lose_weight', target_weight_kg = 68.5
        WHERE id = ${id}`
    })

    it('GET devolve o perfil do fixture (números como número)', async () => {
      const res = await app.inject({ method: 'GET', url: '/users/me', headers: auth(id) })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject(profileResponse)
    })

    it('PATCH aceita cada exemplo válido e devolve o perfil atualizado', async () => {
      const patch = pushContract<{ valid: Record<string, unknown>[]; invalid: unknown[] }>(
        'profile.patch.json',
      )
      for (const body of patch.valid) {
        const res = await app.inject({
          method: 'PATCH',
          url: '/users/me',
          headers: auth(id),
          payload: body,
        })
        expect(res.statusCode).toBe(200)
        expect(res.json()).toMatchObject(body)
      }
      for (const body of patch.invalid) {
        const res = await app.inject({
          method: 'PATCH',
          url: '/users/me',
          headers: auth(id),
          payload: body as Record<string, unknown>,
        })
        expect(res.statusCode).toBe(400)
      }
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth(id),
        payload: { is_admin: true },
      })
      expect(res.statusCode).toBe(400)
      // PUT /users/me/profile (usado pelas versões instaladas) aceita os mesmos campos.
      const put = await app.inject({
        method: 'PUT',
        url: '/users/me/profile',
        headers: auth(id),
        payload: { target_weight_kg: 70 },
      })
      expect(put.statusCode).toBe(200)
      expect(put.json().target_weight_kg).toBe(70)
    })

    it('PATCH sem bearer → 401', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        payload: { push_show_numbers: true },
      })
      expect(res.statusCode).toBe(401)
    })
  })
})
