import type { FastifyInstance } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { env } from '../../shared/env.js'
import type { JwtPayload } from '../../shared/types.js'
import { createExpoPushClient } from '../push/push.client.js'
import { notifyReferrer } from './referral-notify.js'
import {
  REFERRAL_MONTHLY_CAP,
  REFERRAL_REWARD_CREDITS,
  referralLink,
  referralMonthKey,
  referralShareText,
} from './referral-policy.js'
import { registerReferralErrors } from './referrals.errors.js'
import { referralCodeBody } from './referrals.schemas.js'
import {
  assertReferralsEnabled,
  checkReferralCode,
  getOrCreateReferralCode,
  redeemReferral,
} from './referrals.service.js'

const LIST_LIMIT = 50
const auth = async (req: { jwtVerify: () => Promise<unknown> }) => {
  await req.jwtVerify()
}
const limit = { rateLimit: { max: 10, timeWindow: '1 minute' } }

async function notifyAfterRedeem(f: FastifyInstance, referredId: string) {
  const [row] = await f.db<
    { referrer_id: string | null; full_name: string | null }[]
  >`SELECT r.referrer_id, p.full_name FROM referrals r LEFT JOIN profiles p ON p.id=r.referred_id WHERE r.referred_id=${referredId}`
  if (!row?.referrer_id) return
  await notifyReferrer(
    f,
    { referrerId: row.referrer_id, referredId, referredName: row.full_name },
    createExpoPushClient({ accessToken: env.EXPO_ACCESS_TOKEN, timeoutMs: 3000 }),
  )
}

const routes: FastifyPluginAsyncZod = async (f) => {
  registerReferralErrors(f)

  f.get('/config', () => ({
    enabled: env.REFERRALS_ENABLED,
    rewardCredits: REFERRAL_REWARD_CREDITS,
  }))

  f.get('/me', { preHandler: auth }, async (req) => {
    assertReferralsEnabled()
    const userId = (req.user as JwtPayload).sub
    const { code, disabled } = await getOrCreateReferralCode(f, userId)
    const monthKey = referralMonthKey(new Date())
    const [[month], [totals], list] = await Promise.all([
      f.db<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM referrals WHERE referrer_id=${userId} AND month_key=${monthKey} AND referrer_rewarded`,
      f.db<
        { joined: number; rewarded: number }[]
      >`SELECT count(*)::int AS joined, (count(*) FILTER (WHERE referrer_rewarded))::int AS rewarded FROM referrals WHERE referrer_id=${userId}`,
      f.db<
        { full_name: string | null; created_at: Date; referrer_rewarded: boolean }[]
      >`SELECT p.full_name, r.created_at, r.referrer_rewarded FROM referrals r LEFT JOIN profiles p ON p.id=r.referred_id WHERE r.referrer_id=${userId} ORDER BY r.created_at DESC, r.id DESC LIMIT ${LIST_LIMIT}`,
    ])
    return {
      code,
      disabled,
      url: referralLink(code),
      shareText: referralShareText(code),
      monthlyCap: REFERRAL_MONTHLY_CAP,
      rewardedThisMonth: month.n,
      totals: {
        joined: totals.joined,
        rewarded: totals.rewarded,
        earnedCredits: totals.rewarded * REFERRAL_REWARD_CREDITS,
      },
      referrals: list.map((r) => ({
        firstName: r.full_name?.trim().split(/\s+/)[0] || null,
        createdAt: new Date(r.created_at).toISOString(),
        rewarded: r.referrer_rewarded,
      })),
    }
  })

  f.post('/check', { preHandler: auth, config: limit, schema: { body: referralCodeBody } }, (req) =>
    checkReferralCode(f, (req.user as JwtPayload).sub, req.body.code),
  )

  f.post(
    '/redeem',
    { preHandler: auth, config: limit, schema: { body: referralCodeBody } },
    async (req) => {
      assertReferralsEnabled()
      const userId = (req.user as JwtPayload).sub
      const result = await redeemReferral(f, userId, req.body.code)
      // Aguardado (sem waitUntil na Vercel): a transação já commitou e o aviso nunca lança.
      if (result.granted && result.referrer_rewarded)
        await notifyAfterRedeem(f, userId).catch((err) =>
          f.log.error({ err }, 'Referral notify failed'),
        )
      return result
    },
  )
}
export default routes
