-- Migration 036 — peso e kcal originais do scanner guardados no item, para medir
-- quanto o usuário corrige a porção estimada pela IA.
-- Idempotente. Sem ela o app grava como antes (o backend detecta as colunas).
ALTER TABLE public.meal_items
  ADD COLUMN IF NOT EXISTS ai_weight_grams NUMERIC(9,1)
    CHECK (ai_weight_grams IS NULL OR ai_weight_grams > 0),
  ADD COLUMN IF NOT EXISTS ai_calories NUMERIC(9,1)
    CHECK (ai_calories IS NULL OR ai_calories >= 0);
