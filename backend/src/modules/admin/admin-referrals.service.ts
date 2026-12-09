import type { FastifyInstance } from 'fastify'
import { AppError } from '../../shared/errors.js'
import { REFERRAL_UNITS } from '../referrals/referral-policy.js'

/**
 * Cupom de indicação no painel (spec 09/12, Q18): indicações por usuário e
 * desativação/reativação do cupom. Mexe só em referral_codes: nunca em carteira
 * (o resgate trava cupom e depois carteiras) e nunca retira crédito já concedido.
 */
export const REFERRALS_DEFAULT_LIMIT = 100
export const REFERRALS_MAX_LIMIT = 200

/** Créditos de cada indicação premiada (75 unidades = 15 créditos). */
const CREDITS_PER_REWARD = REFERRAL_UNITS / 5

export async function listReferrals(f: FastifyInstance, limit = REFERRALS_DEFAULT_LIMIT) {
  const rows = await f.db<
    {
      user_id: string
      name: string | null
      email: string | null
      code: string
      disabled: boolean
      joined: number
      rewarded: number
    }[]
  >`SELECT c.user_id, p.full_name AS name, u.email::text AS email, c.code,
           c.disabled_at IS NOT NULL AS disabled,
           count(r.id)::int AS joined,
           (count(r.id) FILTER (WHERE r.referrer_rewarded))::int AS rewarded
      FROM referral_codes c
      LEFT JOIN referrals r ON r.referrer_id = c.user_id
      LEFT JOIN profiles p ON p.id = c.user_id
      LEFT JOIN auth.users u ON u.id = c.user_id
     GROUP BY c.user_id, p.full_name, u.email, c.code, c.disabled_at, c.created_at
     ORDER BY joined DESC, c.created_at DESC, c.user_id
     LIMIT ${limit}`
  return {
    items: rows.map((r) => ({
      userId: r.user_id,
      name: r.name,
      email: r.email,
      code: r.code,
      disabled: r.disabled,
      joined: r.joined,
      rewarded: r.rewarded,
      capped: r.joined - r.rewarded,
      earnedCredits: r.rewarded * CREDITS_PER_REWARD,
    })),
  }
}

export async function setReferralDisabled(f: FastifyInstance, userId: string, disabled: boolean) {
  const [row] = await f.db<{ code: string; disabled: boolean }[]>`
    UPDATE referral_codes
       SET disabled_at = CASE WHEN ${disabled} THEN coalesce(disabled_at, now()) ELSE NULL END
     WHERE user_id = ${userId}
     RETURNING code, disabled_at IS NOT NULL AS disabled`
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Este usuário não tem cupom de indicação.')
  return row
}
