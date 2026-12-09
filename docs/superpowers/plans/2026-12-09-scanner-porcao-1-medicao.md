# Plano 1 — Medição da precisão de porção

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Registrar o peso e as kcal originais da IA em cada item salvo, medir a correção do usuário em produção e fazer o avaliador medir erro relativo de peso e kcal contra pratos pesados.

**Architecture:** Duas colunas novas em `meal_items`, gravadas só quando existem (detecção de colunas). O app envia `aiEstimate` capturado na análise. O avaliador ganha variantes configuráveis, kcal de referência e erro percentual.

**Tech Stack:** Fastify, Zod, postgres.js, Vitest (backend) · React Native, Zustand, Jest (app)

**Spec:** [`docs/superpowers/specs/2026-12-09-scanner-precisao-porcao.md`](../specs/2026-12-09-scanner-precisao-porcao.md) — seção 1

## Global Constraints

- Migração manual, número `036`. Sem as colunas, o POST e o PATCH gravam como antes.
- O campo `aiEstimate` no POST é opcional. Builds antigos não o enviam.
- O campo `scan` (dúvida do coach) mantém a regra atual: só vai com `fromScan && !reviewed`.
- Itens com `aiEstimate` ficam com `source = 'ai_vision'`. Nenhum código lê `source` hoje (`grep -rn "source" backend/src/modules/food-log`).
- O conjunto de fotos pesadas e o manifesto ficam fora do repositório.

## Review Focus

- Item manual adicionado na revisão (`fromScan` falso) não envia `aiEstimate`.
- Resultado legado sem `weightGrams` não envia `aiEstimate`, em vez de mandar peso nulo ou 100 g.
- Trocar para uma alternativa mantém o `aiEstimate` da análise original, não o da alternativa.
- O PATCH de uma refeição antiga, sem colunas preenchidas, continua funcionando e não grava zeros.
- Um manifesto antigo do avaliador, sem `calories`, ainda é aceito.

---

### Task 1: Colunas e gravação no backend

**Files:**
- Create: `backend/supabase/migrations/036_meal_items_ai_estimate.sql`
- Create: `backend/src/modules/food-log/meal-ai-estimate-columns.ts`
- Create: `backend/src/modules/food-log/meal-ai-estimate-columns.test.ts`
- Modify: `backend/src/modules/food-log/food-log.schemas.ts` (`addMealBodySchema`, `updateMealBodySchema`)
- Modify: `backend/src/modules/food-log/food-log.service.ts` (`addMeal`, `updateMeal`)
- Test: `backend/src/modules/food-log/food-log.service.test.ts`

**Interfaces:**
- Produces: `hasMealAiEstimateColumns(fastify): Promise<boolean>`, `__resetMealAiEstimateColumnsCache(): void`
- Produces: corpo do POST `/food-log` aceita `aiEstimate?: { weightGrams: number (0.1–100000), calories: number (0–100000) }`

- [ ] **Step 1: Migração** — `ALTER TABLE public.meal_items ADD COLUMN IF NOT EXISTS ai_weight_grams NUMERIC(9,1) CHECK (ai_weight_grams IS NULL OR ai_weight_grams > 0), ADD COLUMN IF NOT EXISTS ai_calories NUMERIC(9,1) CHECK (ai_calories IS NULL OR ai_calories >= 0);` com cabeçalho no padrão de `025_meal_items_scan.sql`.
- [ ] **Step 2: Testes da detecção** — copiar os 3 casos de `meal-fiber-columns.test.ts`: 2 colunas → `true`; 0 ou 1 → `false`; após `true` não consulta de novo.
- [ ] **Step 3: Rodar e ver falhar** — `cd backend && npm test -- src/modules/food-log/meal-ai-estimate-columns.test.ts`. Esperado: FAIL (módulo não existe).
- [ ] **Step 4: Implementar** `meal-ai-estimate-columns.ts` no padrão de `meal-scan-columns.ts`, com as colunas `ai_weight_grams` e `ai_calories`.
- [ ] **Step 5: Testes do serviço** em `food-log.service.test.ts`:
  - `addMeal com aiEstimate e colunas presentes grava ai_weight_grams, ai_calories e source ai_vision`: com `aiEstimate: { weightGrams: 320, calories: 410 }` e item `reviewed` (sem `scan`), o SQL gravado contém `320`, `410` e `'ai_vision'`.
  - `addMeal com aiEstimate e sem colunas grava como antes`: nenhum SQL menciona `ai_weight_grams`.
  - `updateMeal preserva ai_weight_grams e ai_calories do item anterior`: o item reinserido recebe os valores lidos antes do `DELETE`.
  - `updateMeal sem estimativa anterior não grava zeros`: valores lidos `null` → colunas ficam `NULL`.
- [ ] **Step 6: Rodar e ver falhar** — `npm test -- src/modules/food-log/food-log.service.test.ts`.
- [ ] **Step 7: Implementar** — schema: `aiEstimateSchema` exportado em `food-log.schemas.ts`, `addMealBodySchema.aiEstimate` opcional, e `updateMealBodySchema` com `.omit({ date, scan, aiEstimate })`. `addMeal`: após `insertMealItem`, se houver `aiEstimate` e colunas, faça `UPDATE meal_items SET source='ai_vision', ai_weight_grams=…, ai_calories=… WHERE meal_id=…`. `updateMeal`: amplie o `SELECT` que já lê `quantity_g` para trazer `to_jsonb(mi)->>'ai_weight_grams'` e `->>'ai_calories'` (tolerante à coluna ausente) e regrave depois do insert quando não forem nulos e as colunas existirem.
- [ ] **Step 8: Rodar** — `npm test -- src/modules/food-log` e `npx tsc --noEmit`. Esperado: PASS.
- [ ] **Step 9: Commit** — `feat(food-log): guarda peso e kcal originais do scanner no item`

### Task 2: App envia a estimativa original

**Files:**
- Modify: `app/src/shared/services/scanner.service.ts` (`ScanItem`)
- Modify: `app/src/shared/services/food-log.service.ts` (`AddMealPayload`)
- Modify: `app/src/features/scanner/store.ts` (`fromAnalysis`, payload de confirmação)
- Test: `app/src/features/scanner/store.test.ts`

**Interfaces:**
- Consumes: `aiEstimate` do POST (Task 1)
- Produces: `ScanItem.aiEstimate?: { weightGrams: number; calories: number } | null`, preenchido só em `fromAnalysis`

- [ ] **Step 1: Testes** em `store.test.ts`:
  - `confirmar envia aiEstimate com peso e kcal da análise mesmo após editar peso e kcal`: análise `{ weightGrams: 200, calories: 300 }` → `updateItem(peso 300)` → `updateItem(kcal 500)` → `addMeal` recebe `aiEstimate: { weightGrams: 200, calories: 300 }` e nenhum `scan`.
  - `alternativa escolhida mantém aiEstimate da análise`.
  - `item manual não envia aiEstimate`.
  - `resultado legado sem weightGrams não envia aiEstimate`.
- [ ] **Step 2: Rodar e ver falhar** — `cd app && npm test -- --runInBand src/features/scanner/store.test.ts`.
- [ ] **Step 3: Implementar** — `fromAnalysis` grava `aiEstimate` quando `weightGrams` é número válido. O payload inclui `...(i.aiEstimate ? { aiEstimate: i.aiEstimate } : {})`. `chooseAlternative` e `updateItem` não tocam no campo.
- [ ] **Step 4: Rodar** — mesmo comando, mais `npx tsc --noEmit`. Esperado: PASS.
- [ ] **Step 5: Commit** — `feat(scanner): envia a estimativa original da IA ao salvar`

### Task 3: Avaliador mede erro relativo e roda variantes

**Files:**
- Modify: `backend/scripts/scanner-vision-eval.ts`
- Modify: `backend/scripts/run-scanner-vision-eval.ts`
- Test: `backend/scripts/scanner-vision-eval.test.ts`

**Interfaces:**
- Produces: `type Variant = { name: string; apply: (params: ChatCompletionCreateParamsNonStreaming) => ChatCompletionCreateParamsNonStreaming }`
- Produces: `evaluatePhotos(photos, ask, variants: Variant[])` → cada resultado tem `attempts: Record<variantName, Report>`; a `adaptiveSimulation` só existe quando as variantes são exatamente `low` e `high`
- Produces: `detailVariant(detail: 'low' | 'high'): Variant` (o `withDetail` atual)
- Produces: `score(...)` devolve também `weightPercentErrors: number[]` e `caloriesPercentErrors: number[]`; `summarize` devolve `weightMeanAbsolutePercentError` e `caloriesMeanAbsolutePercentError`
- Produces: manifesto aceita `expected[].calories?: number` (positivo)

- [ ] **Step 1: Testes**:
  - `score calcula erro percentual de peso e kcal`: esperado `{ weightGrams: 200, calories: 300 }`, previsto `{ 150 g, 360 kcal }` → `weightPercentErrors` `[25]` e `caloriesPercentErrors` `[20]`.
  - `manifesto sem calories continua válido`.
  - `evaluatePhotos com uma variante faz 1 chamada por foto`.
  - `adaptiveSimulation ausente quando as variantes não são low e high`.
  - Os testes existentes de low × high continuam passando.
- [ ] **Step 2: Rodar e ver falhar** — `cd backend && npm test -- scripts/scanner-vision-eval.test.ts`.
- [ ] **Step 3: Implementar.** Sem rótulo de kcal ou de peso, não há amostra (nunca contar como zero). O limite de chamadas passa a ser `fotos × variantes`. O runner lê `SCANNER_EVAL_VARIANTS` (CSV de `low`/`high`, padrão `low,high`). O plano 2 acrescenta variantes de raciocínio.
- [ ] **Step 4: Rodar** — mesmo comando. Esperado: PASS.
- [ ] **Step 5: Commit** — `feat(eval): erro relativo de peso e kcal e variantes configuráveis`

### Task 4: Protocolo do conjunto pesado e consulta de correção

**Files:**
- Create: `docs/qa/scanner-porcao/protocolo-pratos-pesados.md`
- Modify: `docs/operacao-ia.md` (seção "Qualidade visual do scanner")

- [ ] **Step 1: Protocolo.** Inclui: 40 pratos (28 `development`, 12 `holdout`) cobrindo PF, lanche, café da manhã, massa, fruta e porção de panela. Cada componente é pesado separado em balança de cozinha (resolução de 1 g), sem o prato. As kcal de referência vêm da TACO pelo peso medido. A foto é tirada de cima, com o prato inteiro, e há uma segunda foto em ângulo de 45°. O manifesto JSON segue o formato do avaliador, com fotos e manifesto fora do repositório. Comando: `AI_MODEL_SMOKE=1 SCANNER_EVAL_VARIANTS=high npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <máx>`.
- [ ] **Step 2: Consulta em `operacao-ia.md`.** Por dia: itens `ai_vision` com `ai_weight_grams`, % com `quantity_g <> ai_weight_grams`, média de `ABS(quantity_g - ai_weight_grams)/ai_weight_grams`, viés de peso e de kcal (`calories` × `ai_calories`). Também a ordem de aplicação da migração `036` e o aviso de que a consulta aproximada antiga (por nome e horário) subestima as correções.
- [ ] **Step 3: Commit** — `docs(scanner): protocolo de pratos pesados e consulta de correção`
