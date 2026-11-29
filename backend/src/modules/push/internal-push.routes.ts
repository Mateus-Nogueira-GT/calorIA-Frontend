import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { env } from '../../shared/env.js'
import { createExpoPushClient } from './push.client.js'
import {
  type TickResult,
  processPushReceipts,
  runReengagementTick,
} from './reengagement.service.js'

/**
 * Endpoints chamados pelo Vercel Schedules (vercel.json → `schedules`, alvo
 * `path`). Protegidos por `Authorization: Bearer ${CRON_SECRET}`; sem
 * CRON_SECRET configurado, sempre 401.
 */

const digest = (v: string) => createHash('sha256').update(v).digest()

/** Compara o bearer com o segredo em tempo constante (hash dos dois lados). */
export function cronAuthorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || !header) return false
  const match = /^Bearer (.+)$/.exec(header)
  if (!match) return false
  return timingSafeEqual(digest(match[1]), digest(secret))
}

export interface InternalPushOptions {
  cronSecret?: string
  tick?: (fastify: FastifyInstance) => Promise<TickResult>
  receipts?: (fastify: FastifyInstance) => Promise<{ checked: number; disabled: number }>
}

const expoClient = () => createExpoPushClient({ accessToken: env.EXPO_ACCESS_TOKEN })

export function defaultReceipts(fastify: FastifyInstance) {
  return processPushReceipts({ db: fastify.db, log: fastify.log, client: expoClient() })
}

export function defaultTick(fastify: FastifyInstance): Promise<TickResult> {
  return runReengagementTick({
    db: fastify.db,
    log: fastify.log,
    client: expoClient(),
    config: {
      enabled: env.PUSH_REENGAGEMENT_ENABLED,
      dryRun: env.PUSH_REENGAGEMENT_DRY_RUN,
      allowlist: env.PUSH_REENGAGEMENT_ALLOWLIST,
      maxSends: env.PUSH_TICK_MAX_SENDS,
      maxLookbackMinutes: env.PUSH_TICK_MAX_LOOKBACK,
    },
  })
}

const internalPushRoutes: FastifyPluginAsyncZod<InternalPushOptions> = async (fastify, opts) => {
  const cronSecret = 'cronSecret' in opts ? opts.cronSecret : env.CRON_SECRET
  const tick = opts.tick ?? defaultTick
  const receipts = opts.receipts ?? defaultReceipts

  // O agendador pode mandar POST com content-type JSON e corpo vazio.
  fastify.removeContentTypeParser('application/json')
  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    try {
      done(null, body ? JSON.parse(String(body)) : null)
    } catch (err) {
      done(err as Error, undefined)
    }
  })

  fastify.addHook('onRequest', async (request, reply) => {
    if (!cronAuthorized(request.headers.authorization, cronSecret))
      return reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Não autorizado' })
  })

  fastify.post('/reengagement/tick', { schema: { hide: true } }, async () => tick(fastify))
  fastify.post('/receipts', { schema: { hide: true } }, async () => receipts(fastify))
}

export default internalPushRoutes
