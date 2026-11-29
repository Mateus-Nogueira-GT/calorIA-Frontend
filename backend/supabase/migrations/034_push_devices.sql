-- ============================================================
-- Migration 034 — Aparelhos para push (spec 2026-11-29, §8.1)
-- Idempotente: pode rodar de novo. Não altera dados existentes.
-- ============================================================
-- Um token Expo por aparelho. O token é único: se o aparelho troca de conta,
-- a linha é reatribuída (R8). Exclusão da conta apaga em cascata.
-- Só a API (service role) lê e escreve: RLS ligada sem policies.

CREATE TABLE IF NOT EXISTS public.push_devices (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expo_token    TEXT        NOT NULL UNIQUE
                            CHECK (expo_token ~ '^Expo(nent)?PushToken\[[^]]+\]$'
                                   AND length(expo_token) <= 200),
  platform      TEXT        NOT NULL CHECK (platform IN ('ios', 'android')),
  -- IANA, vindo do aparelho. Validado na API; sem fuso vale São Paulo.
  timezone      TEXT        NOT NULL DEFAULT 'America/Sao_Paulo'
                            CHECK (length(timezone) BETWEEN 1 AND 64),
  app_version   TEXT        CHECK (length(app_version) <= 32),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Atualizado quando o app volta para o primeiro plano (R5).
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Preenchido pelo recibo DeviceNotRegistered; aparelho desligado não recebe.
  disabled_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS push_devices_user_idx ON public.push_devices (user_id);

ALTER TABLE public.push_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_devices FROM PUBLIC, anon, authenticated;
