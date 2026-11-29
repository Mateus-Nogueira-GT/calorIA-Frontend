-- ============================================================
-- Migration 035 — Push de reengajamento (spec 2026-11-29, §8.1)
-- Idempotente: pode rodar de novo. Não altera dados existentes.
-- ============================================================

-- ─── Perfil: meta de peso e preferências ─────────────────────────────────────
-- Lembretes ligados por padrão; números (peso, kg) desligados, porque a
-- notificação aparece na tela bloqueada (§6).
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS target_weight_kg NUMERIC(5, 2)
    CHECK (target_weight_kg BETWEEN 20 AND 400),
  ADD COLUMN IF NOT EXISTS push_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS push_show_numbers BOOLEAN NOT NULL DEFAULT FALSE;

-- ─── Ponto de entrada por episódio (R2) ──────────────────────────────────────
-- Episódio = data do último registro. Passos de dias ≤ enrolled_day nunca saem.
CREATE TABLE IF NOT EXISTS public.push_enrollments (
  user_id       UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  episode_date  DATE        NOT NULL,
  enrolled_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enrolled_day  INTEGER     NOT NULL CHECK (enrolled_day >= 0),
  UNIQUE (user_id, episode_date)
);

-- ─── Envios (todos os tipos de push; R3 olha para todos) ─────────────────────
-- status:
--   sent     → aceito pelo Expo (ticket ok);
--   dry_run  → teria saído; conta como feito no episódio (R6);
--   skipped  → não saiu, com motivo (missed_window, enrolled_mid_episode,
--              daily_cap, became_active, recently_open, circuit_breaker...);
--   failed   → não saiu por erro. Também é o estado da reserva antes do envio
--              (reason = 'in_flight'): se a função cair no meio, a linha fica
--              failed e o passo nunca é reenviado (R1).
-- ticket_ids: [{ "id": "<ticket Expo>", "token": "<ExponentPushToken[...]>" }],
-- para o recibo achar o aparelho (DeviceNotRegistered → disabled_at).
CREATE TABLE IF NOT EXISTS public.push_sends (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind                 TEXT        NOT NULL CHECK (kind ~ '^[a-z_]{1,32}$'),
  episode_date         DATE,
  step                 INTEGER     CHECK (step IN (1, 2, 3, 5, 7, 14, 30)),
  planned_for          TIMESTAMPTZ,
  sent_at              TIMESTAMPTZ,
  status               TEXT        NOT NULL CHECK (status IN ('sent', 'dry_run', 'skipped', 'failed')),
  reason               TEXT        CHECK (length(reason) <= 64),
  ticket_ids           JSONB       NOT NULL DEFAULT '[]'::jsonb,
  opened_at            TIMESTAMPTZ,
  receipts_checked_at  TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT push_sends_reengagement_step_check
    CHECK (kind <> 'reengagement' OR (episode_date IS NOT NULL AND step IS NOT NULL)),
  CONSTRAINT push_sends_skipped_reason_check
    CHECK (status <> 'skipped' OR reason IS NOT NULL),
  -- Cada passo sai no máximo uma vez por episódio. Pushes sem passo (sociais,
  -- no futuro) têm step NULL e não colidem.
  CONSTRAINT push_sends_episode_step_key UNIQUE (user_id, episode_date, step)
);

-- R3: últimos pushes do usuário.
CREATE INDEX IF NOT EXISTS push_sends_user_sent_idx ON public.push_sends (user_id, sent_at);
-- Recibos pendentes.
CREATE INDEX IF NOT EXISTS push_sends_receipts_idx ON public.push_sends (sent_at)
  WHERE status = 'sent' AND receipts_checked_at IS NULL;

ALTER TABLE public.push_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_enrollments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.push_sends FROM PUBLIC, anon, authenticated;

-- ─── Janela do agendador ─────────────────────────────────────────────────────
-- Fim da última janela processada pelo tick. No Vercel Hobby o agendador tem
-- jitter fixo de 15 min: com a janela fixa [agora − 15 min, agora), ticks às
-- 12h16 e 12h44 deixavam 12h16–12h29 descoberto. Cada tick reivindica
-- [max(last_window_end, agora − lookback), agora) e avança o fim. Uma linha só.
CREATE TABLE IF NOT EXISTS public.push_tick_state (
  id               SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_window_end  TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.push_tick_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_tick_state FROM PUBLIC, anon, authenticated;

-- ─── Último registro (§3.2) ──────────────────────────────────────────────────
-- Maior data local entre: meals.meal_date; data local de diet_meals.completed_at;
-- data local de weight_entries.created_at. NULL = nunca registrou (regra 5).
-- SECURITY INVOKER (só a API chama); fora do alcance de anon/authenticated.
CREATE OR REPLACE FUNCTION public.user_last_registro(p_user_id UUID, p_tz TEXT)
RETURNS DATE
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT GREATEST(
    (SELECT max(m.meal_date) FROM public.meals m WHERE m.user_id = p_user_id),
    (SELECT max((dm.completed_at AT TIME ZONE p_tz)::date)
       FROM public.diet_meals dm
       JOIN public.diet_days dd ON dd.id = dm.diet_day_id
       JOIN public.diets d ON d.id = dd.diet_id
      WHERE d.user_id = p_user_id AND dm.completed_at IS NOT NULL),
    (SELECT max((w.created_at AT TIME ZONE p_tz)::date)
       FROM public.weight_entries w WHERE w.user_id = p_user_id)
  )
$$;

-- "Registra com frequência" (§3.3): dias distintos com registro nos 7 dias
-- terminados em p_until (contando ele).
CREATE OR REPLACE FUNCTION public.user_registro_days(p_user_id UUID, p_tz TEXT, p_until DATE)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT count(DISTINCT d)::int FROM (
    SELECT m.meal_date AS d FROM public.meals m
     WHERE m.user_id = p_user_id AND m.meal_date BETWEEN p_until - 6 AND p_until
    UNION ALL
    SELECT (dm.completed_at AT TIME ZONE p_tz)::date
      FROM public.diet_meals dm
      JOIN public.diet_days dd ON dd.id = dm.diet_day_id
      JOIN public.diets dt ON dt.id = dd.diet_id
     WHERE dt.user_id = p_user_id AND dm.completed_at IS NOT NULL
    UNION ALL
    SELECT (w.created_at AT TIME ZONE p_tz)::date FROM public.weight_entries w
     WHERE w.user_id = p_user_id
  ) r
  WHERE d BETWEEN p_until - 6 AND p_until
$$;

REVOKE ALL ON FUNCTION public.user_last_registro(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.user_registro_days(UUID, TEXT, DATE) FROM PUBLIC, anon, authenticated;
