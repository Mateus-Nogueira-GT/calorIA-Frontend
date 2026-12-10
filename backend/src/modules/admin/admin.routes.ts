import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { AppError } from '../../shared/errors.js'
import { registerAdminGuard } from '../../shared/require-admin.js'
import type { JwtPayload } from '../../shared/types.js'
import { assertInvitesEnabled, createInvite } from '../credit-invites/credit-invites.service.js'
import { grantCredits, setUnlimited } from '../credits/credit-grants.service.js'
import { registerCreditErrors } from '../credits/credits.errors.js'
import { assertReferralsEnabled } from '../referrals/referrals.service.js'
import {
  createPackage,
  createPackageBodySchema,
  listAllPackages,
  updatePackage,
  updatePackageBodySchema,
} from '../subscriptions/credit-purchases.service.js'
import { createPlan, listAllPlans, updatePlan } from '../subscriptions/plans.service.js'
import {
  assertCreditPurchasesEnabled,
  assertSubscriptionsEnabled,
} from '../subscriptions/subscriptions.config.js'
import {
  createPlanBodySchema,
  planIdParamsSchema,
  updatePlanBodySchema,
} from '../subscriptions/subscriptions.schemas.js'
import { listInvites } from './admin-invites.service.js'
import { getOverview } from './admin-overview.service.js'
import { listReferrals, setReferralDisabled } from './admin-referrals.service.js'
import { listUsers } from './admin-users.service.js'
import {
  adminOverviewSchema,
  adminUsersResponseSchema,
  errorSchema,
  grantBodySchema,
  grantResponseSchema,
  invitesQuerySchema,
  periodQuerySchema,
  referralsQuerySchema,
  unlimitedBodySchema,
  unlimitedResponseSchema,
  userIdParamsSchema,
  usersQuerySchema,
} from './admin.schemas.js'
const routes: FastifyPluginAsyncZod = async (f) => {
  registerCreditErrors(f)
  f.addHook('preHandler', async (req) => {
    await req.jwtVerify()
  })
  registerAdminGuard(f)

  // Métricas (spec 21/10): só leitura e independentes da flag de convites.
  f.get(
    '/overview',
    { schema: { querystring: periodQuerySchema, response: { 200: adminOverviewSchema } } },
    (req) => getOverview(f, req.query.days),
  )
  f.get(
    '/users',
    { schema: { querystring: usersQuerySchema, response: { 200: adminUsersResponseSchema } } },
    (req) => listUsers(f, (req.user as JwtPayload).sub, req.query),
  )

  // Liberação manual e ilimitado (spec C7): independem da flag de convites.
  f.post(
    '/users/:id/credits',
    {
      schema: {
        params: userIdParamsSchema,
        body: grantBodySchema,
        response: {
          200: grantResponseSchema,
          400: errorSchema.describe('Chave de idempotência ausente ou inválida'),
          404: errorSchema.describe('Usuário não encontrado'),
          409: errorSchema.describe('Chave já usada em outra liberação'),
          422: errorSchema.describe('Liberação inválida'),
        },
      },
    },
    (req) =>
      grantCredits(
        f,
        (req.user as JwtPayload).sub,
        req.params.id,
        req.body.credits,
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key']
          : undefined,
        req.body.note,
      ),
  )
  f.put(
    '/users/:id/unlimited',
    {
      schema: {
        params: userIdParamsSchema,
        body: unlimitedBodySchema,
        response: {
          200: unlimitedResponseSchema,
          404: errorSchema.describe('Usuário não encontrado'),
        },
      },
    },
    (req) => setUnlimited(f, (req.user as JwtPayload).sub, req.params.id, req.body.unlimited),
  )

  await f.register(invitesRoutes)
  await f.register(referralsRoutes)
  await f.register(plansRoutes)
  await f.register(packagesRoutes)
}

/** Cupom de indicação: depende de REFERRALS_ENABLED (escopo próprio, herda JWT e guard). */
const referralsRoutes: FastifyPluginAsyncZod = async (f) => {
  f.addHook('preHandler', async () => assertReferralsEnabled())
  f.get('/referrals', { schema: { querystring: referralsQuerySchema } }, (req) =>
    listReferrals(f, req.query.limit),
  )
  f.post(
    '/referrals/:userId/disable',
    { schema: { params: z.object({ userId: z.string().uuid() }) } },
    (req) => setReferralDisabled(f, req.params.userId, true),
  )
  f.post(
    '/referrals/:userId/enable',
    { schema: { params: z.object({ userId: z.string().uuid() }) } },
    (req) => setReferralDisabled(f, req.params.userId, false),
  )
}

/** Pacotes de recarga: dependem de CREDIT_PURCHASES_ENABLED (escopo próprio, herda JWT e guard). */
const packagesRoutes: FastifyPluginAsyncZod = async (f) => {
  f.addHook('preHandler', async () => assertCreditPurchasesEnabled())
  f.get('/credit-packages', async () => ({ packages: await listAllPackages(f) }))
  f.post('/credit-packages', { schema: { body: createPackageBodySchema } }, (req) =>
    createPackage(f, req.body),
  )
  f.patch(
    '/credit-packages/:id',
    { schema: { params: planIdParamsSchema, body: updatePackageBodySchema } },
    (req) => updatePackage(f, req.params.id, req.body),
  )
}

/** Planos de assinatura: dependem de SUBSCRIPTIONS_ENABLED (escopo próprio, herda JWT e guard). */
const plansRoutes: FastifyPluginAsyncZod = async (f) => {
  f.addHook('preHandler', async () => assertSubscriptionsEnabled())
  f.get('/subscription-plans', () => listAllPlans(f))
  f.post('/subscription-plans', { schema: { body: createPlanBodySchema } }, (req) =>
    createPlan(f, req.body),
  )
  f.patch(
    '/subscription-plans/:id',
    { schema: { params: planIdParamsSchema, body: updatePlanBodySchema } },
    (req) => updatePlan(f, req.params.id, req.body),
  )
}

/** Convites: dependem de CREDIT_INVITES_ENABLED (escopo próprio, herda JWT e guard). */
const invitesRoutes: FastifyPluginAsyncZod = async (f) => {
  f.addHook('preHandler', async () => assertInvitesEnabled())
  f.get('/credit-invites', { schema: { querystring: invitesQuerySchema } }, (req) =>
    listInvites(f, req.query),
  )
  f.post(
    '/credit-invites',
    { schema: { body: z.object({ label: z.string().trim().max(100).optional() }) } },
    (req) =>
      createInvite(
        f,
        (req.user as JwtPayload).sub,
        typeof req.headers['idempotency-key'] === 'string'
          ? req.headers['idempotency-key']
          : undefined,
        req.body.label,
      ),
  )
  f.post(
    '/credit-invites/:id/revoke',
    { schema: { params: z.object({ id: z.string().uuid() }) } },
    async (req) => {
      const [row] =
        await f.db`UPDATE credit_invites SET status='revoked' WHERE id=${req.params.id} AND status='active' RETURNING id,label,status,grant_units,expires_at,created_at,claimed_by`
      if (!row)
        throw new AppError(409, 'INVITE_UNAVAILABLE', 'Convite não está disponível para revogação.')
      return row
    },
  )
}
export default routes
