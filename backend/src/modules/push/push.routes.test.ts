import fastifyJwt from '@fastify/jwt'
import Fastify, { type FastifyError } from 'fastify'
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../shared/errors.js'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import { pushContract } from '../../shared/testing/push-contract.js'
import { updateProfileBodySchema } from '../users/users.schemas.js'
import pushRoutes from './push.routes.js'
import { isValidExpoToken, normalizeTimezone } from './push.service.js'

const USER = '11111111-1111-4111-8111-111111111111'

async function buildTestApp() {
  const fake = fakeFastify()
  const app = Fastify().withTypeProvider<ZodTypeProvider>()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  await app.register(fastifyJwt, { secret: 'test-secret' })
  app.decorate('db', fake.fastify.db)
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error instanceof AppError)
      return reply.status(error.statusCode).send({ error: error.code, message: error.message })
    if (error.validation)
      return reply.status(400).send({ error: 'VALIDATION_ERROR', message: error.message })
    return reply
      .status(error.statusCode ?? 500)
      .send({ error: error.code ?? 'ERR', message: error.message })
  })
  await app.register(pushRoutes, { prefix: '/push' })
  await app.ready()
  const token = app.jwt.sign({ sub: USER })
  return { app, fake, auth: { authorization: `Bearer ${token}` } }
}

const register = pushContract<Record<string, string>>('device-register.request.json')
const invalid = pushContract<{
  request: Record<string, string>
  status: number
  response: { error: string; message: string }
}>('device-register.invalid-token.json')
const seen = pushContract<Record<string, string>>('device-seen.request.json')
const del = pushContract<{ method: 'DELETE'; path: string; status: number }>('device-delete.json')
const opened = pushContract<{ send_id: string }>('opened.request.json')

describe('push routes / contrato (sem banco)', () => {
  it('sem bearer → 401 em todas as rotas', async () => {
    const { app, fake } = await buildTestApp()
    for (const req of [
      { method: 'POST' as const, url: '/push/devices', payload: register },
      { method: 'POST' as const, url: '/push/devices/seen', payload: seen },
      { method: del.method, url: del.path },
      { method: 'POST' as const, url: '/push/opened', payload: opened },
    ]) {
      const res = await app.inject(req)
      expect(res.statusCode).toBe(401)
      expect(res.json().error).toBe('UNAUTHORIZED')
    }
    expect(fake.calls).toHaveLength(0)
    await app.close()
  })

  it('token malformado → 422 INVALID_PUSH_TOKEN, exatamente como o fixture', async () => {
    const { app, fake, auth } = await buildTestApp()
    const res = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth,
      payload: invalid.request,
    })
    expect(res.statusCode).toBe(invalid.status)
    expect(res.json()).toEqual(invalid.response)
    expect(fake.calls).toHaveLength(0)
    for (const req of [
      { method: 'POST' as const, url: '/push/devices/seen', payload: { token: 'abc' } },
      { method: 'DELETE' as const, url: '/push/devices/abc' },
    ]) {
      const r = await app.inject({ ...req, headers: auth })
      expect(r.statusCode).toBe(422)
      expect(r.json().error).toBe('INVALID_PUSH_TOKEN')
    }
    await app.close()
  })

  it('opened sem uuid → 400', async () => {
    const { app, auth } = await buildTestApp()
    const res = await app.inject({
      method: 'POST',
      url: '/push/opened',
      headers: auth,
      payload: { send_id: 'nao-e-uuid' },
    })
    expect(res.statusCode).toBe(400)
    await app.close()
  })

  it('plataforma desconhecida → 400', async () => {
    const { app, auth } = await buildTestApp()
    const res = await app.inject({
      method: 'POST',
      url: '/push/devices',
      headers: auth,
      payload: { ...register, platform: 'web' },
    })
    expect(res.statusCode).toBe(400)
    await app.close()
  })
})

describe('isValidExpoToken / normalizeTimezone', () => {
  it('aceita ExponentPushToken[...] e ExpoPushToken[...]', () => {
    expect(isValidExpoToken(register.token)).toBe(true)
    expect(isValidExpoToken('ExpoPushToken[abc]')).toBe(true)
    for (const bad of [
      'abc',
      'ExponentPushToken[]',
      'ExponentPushToken[a',
      `ExpoPushToken[${'a'.repeat(300)}]`,
    ])
      expect(isValidExpoToken(bad)).toBe(false)
  })

  it('fuso IANA válido passa; inválido ou ausente vira America/Sao_Paulo', () => {
    expect(normalizeTimezone('America/Manaus')).toBe('America/Manaus')
    expect(normalizeTimezone('Europe/Lisbon')).toBe('Europe/Lisbon')
    expect(normalizeTimezone('Marte/Olympus')).toBe('America/Sao_Paulo')
    expect(normalizeTimezone(undefined)).toBe('America/Sao_Paulo')
    expect(normalizeTimezone('')).toBe('America/Sao_Paulo')
  })
})

describe('PATCH /users/me — campos novos (profile.patch.json)', () => {
  const patch = pushContract<{ valid: unknown[]; invalid: unknown[] }>('profile.patch.json')

  it('aceita os exemplos válidos e recusa os inválidos', () => {
    for (const body of patch.valid)
      expect(updateProfileBodySchema.safeParse(body).success).toBe(true)
    for (const body of patch.invalid)
      expect(updateProfileBodySchema.safeParse(body).success).toBe(false)
  })

  it('is_admin continua recusado junto com os campos novos', () => {
    expect(
      updateProfileBodySchema.safeParse({ push_show_numbers: true, is_admin: false }).success,
    ).toBe(false)
  })
})
