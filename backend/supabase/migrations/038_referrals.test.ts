import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Lê o SQL da migração 038 como texto e confere as peças principais.
const sql = readFileSync(new URL('./038_referrals.sql', import.meta.url), 'utf8')
const flat = sql.replace(/\s+/g, ' ')

describe('038_referrals.sql', () => {
  it('cria referral_codes com CHECK do formato do código', () => {
    expect(flat).toContain('CREATE TABLE IF NOT EXISTS public.referral_codes')
    expect(flat).toContain("CHECK (code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$')")
  })

  it('cria referrals com month_key validado e índice parcial do teto', () => {
    expect(flat).toContain('CREATE TABLE IF NOT EXISTS public.referrals')
    expect(flat).toContain("month_key text NOT NULL CHECK (month_key ~ '^\\d{4}-\\d{2}$')")
    expect(flat).toContain('referrer_rewarded boolean NOT NULL')
    expect(flat).toContain('ON public.referrals(referrer_id, month_key) WHERE referrer_rewarded')
  })

  it('recria credit_ledger_kind_check com os 7 kinds atuais mais os de indicação', () => {
    expect(flat).toContain(
      "ADD CONSTRAINT credit_ledger_kind_check CHECK(kind IN ('welcome','debit','grant','subscription','subscription_reversal','purchase','purchase_reversal','referral_bonus','referral_reward'))",
    )
  })

  it('recria credit_ledger_units_check com as 5 cláusulas atuais mais a de indicação', () => {
    expect(flat).toContain("(kind='welcome' AND units=75) OR (kind='debit' AND units<0)")
    expect(flat).toContain("OR (kind='grant' AND units BETWEEN 5 AND 5000)")
    expect(flat).toContain(
      "OR (kind IN ('subscription','purchase') AND units BETWEEN 5 AND 500000)",
    )
    expect(flat).toContain("OR (kind IN ('subscription_reversal','purchase_reversal') AND units<0)")
    expect(flat).toContain("OR (kind IN ('referral_bonus','referral_reward') AND units=75)")
  })

  it('não derruba credit_ledger_subscription_ref_check', () => {
    expect(flat).not.toMatch(/DROP CONSTRAINT[^;]*credit_ledger_subscription_ref_check/)
  })

  it('liga referral_id ao extrato com unicidade por (referral_id, kind)', () => {
    expect(flat).toContain(
      'ALTER TABLE public.credit_ledger ADD COLUMN IF NOT EXISTS referral_id uuid REFERENCES public.referrals(id)',
    )
    expect(flat).toContain('UNIQUE(referral_id, kind)')
  })

  it('credit_welcome_claims aceita invite_id ou referral_id, exatamente um', () => {
    expect(flat).toContain('ALTER COLUMN invite_id DROP NOT NULL')
    expect(flat).toContain(
      'ADD COLUMN IF NOT EXISTS referral_id uuid UNIQUE REFERENCES public.referrals(id)',
    )
    expect(flat).toContain('CHECK ((invite_id IS NULL) <> (referral_id IS NULL))')
  })

  it('recria credit_ledger_immutable() protegendo referral_id', () => {
    expect(flat).toContain('CREATE OR REPLACE FUNCTION public.credit_ledger_immutable()')
    expect(flat).toContain('OR NEW.referral_id IS DISTINCT FROM OLD.referral_id')
    expect(flat).toContain('OR NEW.payment_ref IS DISTINCT FROM OLD.payment_ref')
    expect(flat).toContain('REVOKE ALL ON FUNCTION public.credit_ledger_immutable() FROM PUBLIC')
  })

  it('amplia notifications.type só quando a tabela existe', () => {
    expect(flat).toContain("to_regclass('public.notifications') IS NOT NULL")
    expect(flat).toContain(
      "CHECK (type IN ('like', 'comment', 'challenge_invite', 'challenge_rank', 'friend_request', 'friend_accepted', 'referral_reward'))",
    )
  })

  it('habilita RLS e revoga acesso nas duas tabelas novas', () => {
    expect(flat).toContain("ARRAY['referral_codes','referrals']")
    expect(flat).toContain('ENABLE ROW LEVEL SECURITY')
    expect(flat).toContain('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated')
  })
})
