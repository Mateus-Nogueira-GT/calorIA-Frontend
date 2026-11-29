import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { JwtPayload } from '../../shared/types.js'
import {
  errorSchema,
  profileSchema,
  updateProfileBodySchema,
  uploadAvatarBodySchema,
} from './users.schemas.js'
import {
  deleteUserAccount,
  getUserProfile,
  updateUserProfile,
  uploadUserAvatar,
} from './users.service.js'

const usersRoutes: FastifyPluginAsyncZod = async (fastify) => {
  // Todas as rotas deste módulo exigem autenticação via JWT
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

  /**
   * GET /users/me
   * Retorna o perfil completo do usuário autenticado.
   */
  fastify.get(
    '/me',
    {
      schema: {
        tags: ['Users'],
        summary: 'Meu perfil',
        description: 'Retorna todos os dados do perfil do usuário autenticado.',
        security: [{ bearerAuth: [] }],
        response: {
          200: profileSchema,
          401: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      const profile = await getUserProfile(fastify, userId)
      return reply.send(profile)
    },
  )

  /**
   * PUT /users/me/profile
   * Atualiza dados do perfil (peso, altura, objetivo, restrições, etc.)
   */
  fastify.put(
    '/me/profile',
    {
      schema: {
        tags: ['Users'],
        summary: 'Atualizar perfil',
        description: 'Atualiza parcialmente o perfil. Envie apenas os campos que deseja alterar.',
        security: [{ bearerAuth: [] }],
        body: updateProfileBodySchema,
        response: {
          200: profileSchema,
          401: errorSchema,
          404: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      const profile = await updateUserProfile(fastify, userId, request.body)
      return reply.send(profile)
    },
  )

  /**
   * PATCH /users/me
   * Mesmo corpo e resposta de PUT /users/me/profile (contrato do push, spec
   * 2026-11-29 §7.1). O PUT continua para as versões instaladas do app.
   */
  fastify.patch(
    '/me',
    {
      schema: {
        tags: ['Users'],
        summary: 'Atualizar perfil (parcial)',
        description: 'Atualiza parcialmente o perfil. Envie apenas os campos que deseja alterar.',
        security: [{ bearerAuth: [] }],
        body: updateProfileBodySchema,
        response: {
          200: profileSchema,
          401: errorSchema,
          404: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      const profile = await updateUserProfile(fastify, userId, request.body)
      return reply.send(profile)
    },
  )

  /**
   * POST /users/me/avatar
   * Recebe a foto (data URL base64), envia ao Storage e grava a URL no perfil.
   */
  fastify.post(
    '/me/avatar',
    {
      // Imagens base64 estouram o limite padrão de 1MB do Fastify.
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        tags: ['Users'],
        summary: 'Atualizar foto de perfil',
        description: 'Envia uma imagem (data URL base64). Salva no Storage e atualiza avatar_url.',
        security: [{ bearerAuth: [] }],
        body: uploadAvatarBodySchema,
        response: {
          200: profileSchema,
          401: errorSchema,
          404: errorSchema,
          422: errorSchema,
          502: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      const profile = await uploadUserAvatar(fastify, userId, request.body.image)
      return reply.send(profile)
    },
  )

  /**
   * DELETE /users/me
   * Exclui permanentemente a conta e todos os dados do usuário autenticado.
   * Exigência da política do Google Play para apps com criação de conta.
   */
  fastify.delete(
    '/me',
    {
      schema: {
        tags: ['Users'],
        summary: 'Excluir minha conta',
        description:
          'Exclui permanentemente a conta e todos os dados associados. Ação irreversível.',
        security: [{ bearerAuth: [] }],
        response: {
          204: z.null(),
          401: errorSchema,
          502: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const { sub: userId } = request.user as JwtPayload
      await deleteUserAccount(fastify, userId)
      return reply.status(204).send(null)
    },
  )
}

export default usersRoutes
