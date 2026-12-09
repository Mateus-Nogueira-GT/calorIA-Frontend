import { randomBytes } from 'node:crypto'
import { env } from '../../shared/env.js'
import { CREDIT_POLICY } from '../credits/credit-policy.js'

export const REFERRAL_UNITS = 75
// Fonte única do "15 créditos por indicação" (5 unidades = 1 crédito, CREDIT_POLICY.units_per_credit).
export const REFERRAL_REWARD_CREDITS = REFERRAL_UNITS / CREDIT_POLICY.units_per_credit
export const REFERRAL_MONTHLY_CAP = 20
export const REFERRAL_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const REFERRAL_CODE_LENGTH = 6
const REFERRAL_CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/
// 7 * 32: bytes acima disso enviesariam o alfabeto de 32 símbolos.
const REJECTION_LIMIT = 224

export function normalizeReferralCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, '')
  return REFERRAL_CODE_PATTERN.test(code) ? code : null
}

export function generateReferralCode(random: (n: number) => Buffer = randomBytes): string {
  let code = ''
  while (code.length < REFERRAL_CODE_LENGTH) {
    for (const byte of random(REFERRAL_CODE_LENGTH - code.length)) {
      if (byte >= REJECTION_LIMIT) continue
      code += REFERRAL_CODE_ALPHABET[byte % REFERRAL_CODE_ALPHABET.length]
    }
  }
  return code
}

const monthFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
})

export function referralMonthKey(at: Date): string {
  const parts = monthFormatter.formatToParts(at)
  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  return `${year}-${month}`
}

export function referralLink(code: string): string {
  return `${env.REFERRAL_PUBLIC_URL}?c=${code}`
}

export function referralShareText(code: string): string {
  return `Tô usando o CalorIA pra contar calorias por foto. Usa meu cupom ${code} e ganha 15 créditos: ${referralLink(code)}`
}

export function referralRewardMessage(fullName: string | null): string {
  const first = fullName?.trim().split(/\s+/)[0]
  return `${first || 'Alguém'} entrou pelo seu cupom: +15 créditos`
}
