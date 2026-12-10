import { describe, expect, it } from 'vitest'
import {
  REFERRAL_CODE_ALPHABET,
  REFERRAL_MONTHLY_CAP,
  REFERRAL_UNITS,
  generateReferralCode,
  normalizeReferralCode,
  referralLink,
  referralMonthKey,
  referralRewardMessage,
  referralShareText,
} from './referral-policy.js'

describe('referral-policy', () => {
  it('expõe constantes', () => {
    expect(REFERRAL_UNITS).toBe(75)
    expect(REFERRAL_MONTHLY_CAP).toBe(20)
    expect(REFERRAL_CODE_ALPHABET).toHaveLength(32)
  })

  it('normalizeReferralCode', () => {
    expect(normalizeReferralCode(' k7m-x3p ')).toBe('K7MX3P')
    expect(normalizeReferralCode('K7MX30')).toBeNull()
    expect(normalizeReferralCode('ABC')).toBeNull()
  })

  it('generateReferralCode respeita o alfabeto', () => {
    for (let i = 0; i < 1000; i++) {
      expect(generateReferralCode()).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/)
    }
  })

  it('generateReferralCode rejeita bytes >= 224', () => {
    const seq = [255, 224, 0, 1, 31, 32, 63]
    let i = 0
    const random = (n: number) =>
      Buffer.from(Array.from({ length: n }, () => seq[i++ % seq.length]))
    expect(generateReferralCode(random)).toBe(
      `23${REFERRAL_CODE_ALPHABET[31]}2${REFERRAL_CODE_ALPHABET[31]}${REFERRAL_CODE_ALPHABET[0]}`,
    )
  })

  it('referralMonthKey usa São Paulo', () => {
    expect(referralMonthKey(new Date('2027-01-01T02:30:00Z'))).toBe('2026-12')
    expect(referralMonthKey(new Date('2027-01-01T03:30:00Z'))).toBe('2027-01')
  })

  it('link e texto de compartilhamento', () => {
    expect(referralLink('K7MX3P')).toBe('https://app.caloriaoficial.com.br/convite?c=K7MX3P')
    expect(referralShareText('K7MX3P')).toBe(
      'Tô usando o CalorIA pra contar calorias por foto. Usa meu cupom K7MX3P e ganha 15 créditos: https://app.caloriaoficial.com.br/convite?c=K7MX3P',
    )
  })

  it('referralRewardMessage', () => {
    expect(referralRewardMessage('Ana Paula Souza')).toBe('Ana entrou pelo seu cupom: +15 créditos')
    expect(referralRewardMessage(null)).toBe('Alguém entrou pelo seu cupom: +15 créditos')
    expect(referralRewardMessage('  ')).toBe('Alguém entrou pelo seu cupom: +15 créditos')
  })
})
