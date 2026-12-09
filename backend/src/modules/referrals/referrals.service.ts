import type { FastifyInstance } from 'fastify'
import { env } from '../../shared/env.js'
import { AppError } from '../../shared/errors.js'
import { type CreditTransaction, ensureWallet } from '../credits/credits.service.js'
import {
  REFERRAL_MONTHLY_CAP,
  REFERRAL_UNITS,
  generateReferralCode,
  normalizeReferralCode,
  referralMonthKey,
} from './referral-policy.js'
import { ReferralError } from './referrals.errors.js'

const CODE_ATTEMPTS = 5

interface CodeRow {
  user_id: string
  code: string
  disabled_at: Date | null
}
interface Wallet {
  balance_units: number
  available_units: number
}
export interface RedeemReferralResult extends Wallet {
  granted: boolean
  grant_units: typeof REFERRAL_UNITS
  referrer_rewarded: boolean
}

export function assertReferralsEnabled() {
  if (!env.REFERRALS_ENABLED) throw new AppError(404, 'NOT_FOUND', 'Recurso não encontrado')
}

/**
 * Cupom fixo do usuário, criado na primeira consulta. ON CONFLICT (user_id) torna
 * chamadas simultâneas seguras; colisão de `code` com outro usuário é violação de
 * UNIQUE e gera outro código, até 5 tentativas (fora de transação: cada INSERT
 * falho não contamina o próximo).
 */
export async function getOrCreateReferralCode(
  f: FastifyInstance,
  userId: string,
  generate: () => string = generateReferralCode,
): Promise<{ code: string; disabled: boolean }> {
  assertReferralsEnabled()
  const read = async () => {
    const [row] = await f.db<
      CodeRow[]
    >`SELECT user_id,code,disabled_at FROM referral_codes WHERE user_id=${userId}`
    return row ? { code: row.code, disabled: row.disabled_at !== null } : null
  }
  const existing = await read()
  if (existing) return existing
  for (let attempt = 1; ; attempt++) {
    try {
      await f.db`INSERT INTO referral_codes(user_id,code) VALUES(${userId},${generate()}) ON CONFLICT (user_id) DO NOTHING`
      break
    } catch (error) {
      const pg = error as { code?: string; constraint_name?: string }
      const collision = pg.code === '23505' && pg.constraint_name === 'referral_codes_code_key'
      if (!collision || attempt >= CODE_ATTEMPTS) throw error
    }
  }
  const created = await read()
  if (!created) throw new Error('referral code vanished after insert')
  return created
}

type Verdict = { replay: null } | { replay: { referrer_rewarded: boolean } }

/**
 * Recusas na ordem da tabela da spec. Roda com o cupom e a carteira do indicado
 * travados (no resgate) ou sem travas (na validação, que não escreve).
 * A repetição do mesmo resgate (o bônus da conta veio deste mesmo cupom) não é
 * erro: é conferida logo depois de achar o cupom, como em `redeemInvite`, para
 * que um retry depois do sucesso devolva `granted: false` mesmo se o cupom tiver
 * sido desativado depois.
 */
async function judge(
  tx: CreditTransaction,
  userId: string,
  row: CodeRow | undefined,
  requireProfile: boolean,
): Promise<Verdict> {
  if (!row) throw new ReferralError('REFERRAL_CODE_UNAVAILABLE')
  const [prior] = await tx<
    { referral_id: string | null; code: string | null; referrer_rewarded: boolean | null }[]
  >`
    SELECT c.referral_id,r.code,r.referrer_rewarded FROM credit_welcome_claims c
    LEFT JOIN referrals r ON r.id=c.referral_id WHERE c.user_id=${userId}`
  if (prior?.referral_id && prior.code === row.code)
    return { replay: { referrer_rewarded: Boolean(prior.referrer_rewarded) } }
  if (row.disabled_at) throw new ReferralError('REFERRAL_CODE_UNAVAILABLE')
  if (row.user_id === userId) throw new ReferralError('REFERRAL_SELF')
  const [account] = await tx<
    { is_new: boolean }[]
  >`SELECT created_at >= now() - interval '7 days' AS is_new FROM auth.users WHERE id=${userId}`
  if (!account?.is_new) throw new ReferralError('REFERRAL_ACCOUNT_NOT_NEW')
  if (prior) throw new ReferralError('WELCOME_ALREADY_CLAIMED')
  if (requireProfile) {
    const [profile] = await tx<
      { complete: boolean }[]
    >`SELECT height_cm IS NOT NULL AND weight_kg IS NOT NULL AND goal IS NOT NULL AS complete FROM profiles WHERE id=${userId}`
    if (!profile?.complete) throw new ReferralError('REFERRAL_PROFILE_INCOMPLETE')
  }
  return { replay: null }
}

/** Valida o cupom no ProfileSetup: as mesmas recusas do resgate, menos perfil incompleto. */
export async function checkReferralCode(
  f: FastifyInstance,
  userId: string,
  raw: string,
): Promise<{ valid: true; code: string }> {
  assertReferralsEnabled()
  const code = normalizeReferralCode(raw)
  if (!code) throw new ReferralError('REFERRAL_CODE_UNAVAILABLE')
  const [row] = await f.db<
    CodeRow[]
  >`SELECT user_id,code,disabled_at FROM referral_codes WHERE code=${code}`
  await judge(f.db, userId, row, false)
  return { valid: true, code }
}

const lockWallet = async (tx: CreditTransaction, id: string) => {
  await ensureWallet(tx, id)
  await tx`SELECT user_id FROM credit_wallets WHERE user_id=${id} FOR UPDATE`
}

export async function redeemReferral(
  f: FastifyInstance,
  userId: string,
  raw: string,
): Promise<RedeemReferralResult> {
  assertReferralsEnabled()
  const code = normalizeReferralCode(raw)
  if (!code) throw new ReferralError('REFERRAL_CODE_UNAVAILABLE')
  return f.db.begin(async (tx) => {
    // Ordem das travas, a mesma em todo resgate:
    //   1. a linha do cupom (FOR UPDATE), antes de qualquer outra trava;
    //   2. as carteiras envolvidas (indicado e quem indicou) em ordem crescente de user_id,
    //      cada uma com ensureWallet + FOR UPDATE (o INSERT da carteira nova também trava).
    // Cada transação trava um único cupom e nada antes dele, e as carteiras sempre na
    // mesma ordem global, então não há ciclo de espera. A ordem "carteira do indicado,
    // cupom, carteira de quem indicou" travava (40P01) quando dois amigos novos trocavam
    // cupons ao mesmo tempo: A segurava a própria carteira e esperava a de B, e vice-versa.
    // Os outros caminhos que mexem em carteira (débito, convite, grant, webhook) travam
    // uma carteira só e nunca um cupom. O cupom travado serializa o teto mensal.
    const [row] = await tx<
      CodeRow[]
    >`SELECT user_id,code,disabled_at FROM referral_codes WHERE code=${code} FOR UPDATE`
    if (!row) throw new ReferralError('REFERRAL_CODE_UNAVAILABLE')
    const referrerId = row.user_id
    for (const id of [...new Set([userId, referrerId])].sort()) await lockWallet(tx, id)
    const verdict = await judge(tx, userId, row, true)
    if (verdict.replay) {
      const [w] = await tx<
        Wallet[]
      >`SELECT balance_units,balance_units-reserved_units AS available_units FROM credit_wallets WHERE user_id=${userId}`
      return {
        granted: false,
        grant_units: REFERRAL_UNITS,
        referrer_rewarded: verdict.replay.referrer_rewarded,
        ...w,
      }
    }
    const monthKey = referralMonthKey(new Date())
    const [{ rewarded }] = await tx<
      { rewarded: number }[]
    >`SELECT count(*)::int AS rewarded FROM referrals WHERE referrer_id=${referrerId} AND month_key=${monthKey} AND referrer_rewarded`
    const referrerRewarded = rewarded < REFERRAL_MONTHLY_CAP
    const [referral] = await tx<
      { id: string }[]
    >`INSERT INTO referrals(referrer_id,referred_id,code,month_key,referrer_rewarded) VALUES(${referrerId},${userId},${code},${monthKey},${referrerRewarded}) RETURNING id`
    await tx`INSERT INTO credit_welcome_claims(user_id,referral_id) VALUES(${userId},${referral.id})`
    const [w] = await tx<
      Wallet[]
    >`UPDATE credit_wallets SET balance_units=balance_units+${REFERRAL_UNITS} WHERE user_id=${userId} RETURNING balance_units,balance_units-reserved_units AS available_units`
    await tx`INSERT INTO credit_ledger(user_id,referral_id,actor_id,kind,units) VALUES(${userId},${referral.id},${userId},'referral_bonus',${REFERRAL_UNITS})`
    if (referrerRewarded) {
      await tx`UPDATE credit_wallets SET balance_units=balance_units+${REFERRAL_UNITS} WHERE user_id=${referrerId}`
      await tx`INSERT INTO credit_ledger(user_id,referral_id,actor_id,kind,units) VALUES(${referrerId},${referral.id},${userId},'referral_reward',${REFERRAL_UNITS})`
    }
    return {
      granted: true,
      grant_units: REFERRAL_UNITS,
      referrer_rewarded: referrerRewarded,
      ...w,
    }
  })
}
