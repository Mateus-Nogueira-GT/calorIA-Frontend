-- Cupom de indicação: um código por usuário, resgate único por conta indicada e
-- créditos (75) para quem indica e para quem é indicado. Reaplicável sem erro.
-- As migrations anteriores não são editadas (podem já estar aplicadas).

CREATE TABLE IF NOT EXISTS public.referral_codes (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$'),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.referrals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  referred_id     uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  code            text NOT NULL,
  month_key       text NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  referrer_rewarded boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- Teto mensal e lista de quem indica (índice simples, cobre as duas consultas).
DROP INDEX IF EXISTS public.referrals_referrer_month_idx;
CREATE INDEX IF NOT EXISTS referrals_referrer_month_all_idx
  ON public.referrals(referrer_id, month_key);

-- Um bônus de boas-vindas por conta: ou convite de admin, ou cupom.
ALTER TABLE public.credit_welcome_claims
  ADD COLUMN IF NOT EXISTS referral_id uuid UNIQUE REFERENCES public.referrals(id);
ALTER TABLE public.credit_welcome_claims ALTER COLUMN invite_id DROP NOT NULL;
ALTER TABLE public.credit_welcome_claims DROP CONSTRAINT IF EXISTS credit_welcome_claims_one_source_check;
ALTER TABLE public.credit_welcome_claims
  ADD CONSTRAINT credit_welcome_claims_one_source_check
  CHECK ((invite_id IS NULL) <> (referral_id IS NULL));

-- Extrato: bônus da pessoa indicada e recompensa de quem indicou, únicos por indicação.
ALTER TABLE public.credit_ledger
  ADD COLUMN IF NOT EXISTS referral_id uuid REFERENCES public.referrals(id);
ALTER TABLE public.credit_ledger DROP CONSTRAINT IF EXISTS credit_ledger_kind_check;
ALTER TABLE public.credit_ledger DROP CONSTRAINT IF EXISTS credit_ledger_units_check;
ALTER TABLE public.credit_ledger DROP CONSTRAINT IF EXISTS credit_ledger_referral_id_kind_key;
-- credit_ledger_subscription_ref_check (de 027) permanece como está.
ALTER TABLE public.credit_ledger
  ADD CONSTRAINT credit_ledger_kind_check CHECK(kind IN ('welcome','debit','grant','subscription','subscription_reversal','purchase','purchase_reversal','referral_bonus','referral_reward')),
  ADD CONSTRAINT credit_ledger_units_check CHECK(
    (kind='welcome' AND units=75) OR (kind='debit' AND units<0)
    OR (kind='grant' AND units BETWEEN 5 AND 5000)
    OR (kind IN ('subscription','purchase') AND units BETWEEN 5 AND 500000)
    OR (kind IN ('subscription_reversal','purchase_reversal') AND units<0)
    OR (kind IN ('referral_bonus','referral_reward') AND units=75)),
  ADD CONSTRAINT credit_ledger_referral_id_kind_key UNIQUE(referral_id, kind);

-- Igual à versão de 026, agora também protegendo referral_id.
CREATE OR REPLACE FUNCTION public.credit_ledger_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'credit ledger is append only'; END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
 OR NEW.invite_id IS DISTINCT FROM OLD.invite_id OR NEW.kind IS DISTINCT FROM OLD.kind
 OR NEW.units IS DISTINCT FROM OLD.units OR NEW.created_at IS DISTINCT FROM OLD.created_at
 OR (NEW.note IS DISTINCT FROM OLD.note AND NEW.note IS NOT NULL)
 OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
 OR NEW.payment_ref IS DISTINCT FROM OLD.payment_ref
 OR NEW.referral_id IS DISTINCT FROM OLD.referral_id
 OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL)
 OR (NEW.actor_id IS DISTINCT FROM OLD.actor_id AND NEW.actor_id IS NOT NULL)
 THEN RAISE EXCEPTION 'credit ledger is append only'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.credit_ledger_immutable() FROM PUBLIC;

-- Notificação no app para quem indicou. A tabela pode não existir em bancos de teste.
DO $$ BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
    ALTER TABLE public.notifications
      ADD CONSTRAINT notifications_type_check
      CHECK (type IN ('like', 'comment', 'challenge_invite', 'challenge_rank', 'friend_request', 'friend_accepted', 'referral_reward'));
  END IF;
END $$;

-- Só a API acessa. RLS é defesa em profundidade no schema público exposto.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['referral_codes','referrals'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
 END LOOP;
END $$;
