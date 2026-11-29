import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { JwtPayload } from '../../shared/types.js'
import {
  deviceSeenBodySchema,
  deviceTokenParamsSchema,
  errorSchema,
  openedBodySchema,
  registerDeviceBodySchema,
} from './push.schemas.js'
import { markDeviceSeen, markOpened, registerDevice, removeDevice } from './push.service.js'

/** Aparelhos e aberturas de push (spec 2026-11-29 §7.1). */
const pushRoutes: FastifyPluginAsyncZod = async (fastify) => {
  fastify.addHook('preHandler', async (request, reply) => {
    try {
      await request.jwtVerify()
    } catch {
      return reply.status(401).send({
        error: 'UNAUTHORIZED',
        message: 'Token inválido ou ausente. Faça login novamente.',
      })
    }
  })

  const responses = { 204: z.null(), 400: errorSchema, 401: errorSchema, 422: errorSchema }

  fastify.post(
    '/devices',
    {
      schema: {
        tags: ['Push'],
        summary: 'Registrar aparelho para push',
        security: [{ bearerAuth: [] }],
        body: registerDeviceBodySchema,
        response: responses,
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      await registerDevice(fastify, userId, request.body)
      return reply.status(204).send(null)
    },
  )

  fastify.post(
    '/devices/seen',
    {
      schema: {
        tags: ['Push'],
        summary: 'App voltou ao primeiro plano',
        security: [{ bearerAuth: [] }],
        body: deviceSeenBodySchema,
        response: responses,
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      await markDeviceSeen(fastify, userId, request.body)
      return reply.status(204).send(null)
    },
  )

  fastify.delete(
    '/devices/:token',
    {
      schema: {
        tags: ['Push'],
        summary: 'Remover aparelho (logout)',
        security: [{ bearerAuth: [] }],
        params: deviceTokenParamsSchema,
        response: responses,
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      await removeDevice(fastify, userId, request.params.token)
      return reply.status(204).send(null)
    },
  )

  fastify.post(
    '/opened',
    {
      schema: {
        tags: ['Push'],
        summary: 'Notificação tocada',
        security: [{ bearerAuth: [] }],
        body: openedBodySchema,
        response: { ...responses, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      await markOpened(fastify, userId, request.body.send_id)
      return reply.status(204).send(null)
    },
  )
}

export default pushRoutes
