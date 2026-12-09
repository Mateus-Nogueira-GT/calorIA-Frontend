# Plano 2 — Estimativa de peso com referência de escala

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer o modelo estimar gramas a partir de uma referência de escala visível, com raciocínio configurável, e provar o ganho no `holdout` antes de virar padrão.

**Architecture:** Um prompt v4 e o campo interno `scaleReference` no schema enviado ao modelo. Duas variáveis de ambiente escolhem o prompt (`v3` | `v4`) e o esforço de raciocínio. Cada combinação tem chave de cache própria. O contrato com o app não muda.

**Tech Stack:** Fastify, Zod, OpenAI SDK via OpenRouter, Vitest

**Spec:** [`docs/superpowers/specs/2026-12-09-scanner-precisao-porcao.md`](../specs/2026-12-09-scanner-precisao-porcao.md) — seção 2

**Depende de:** Plano 1, Task 3 (avaliador com variantes e erro relativo)

## Global Constraints

- `OPENAI_VISION_PROMPT`: `v3` | `v4`, padrão `v3` até o aceite (o merge não muda o comportamento em produção; a troca é feita na env da Vercel). Com `v3`, prompt, schema e chave de cache são exatamente os de hoje (`items-weight-alt-v3`, com sufixo `:high` quando `detail=high`).
- `OPENAI_VISION_REASONING_EFFORT`: `low` | `medium` | `high`, padrão `low` até o aceite (decisão em aberto na spec).
- Teto de tokens por nível: `low` 4000, `medium` 8000, `high` 12000.
- `scaleReference` nunca sai na resposta da API nem vai para o `scan_cache`.
- O schema de leitura aceita a falta de `scaleReference` (fallback do OpenRouter) como `'nenhuma'`.
- Strings em env vazia contam como ausentes (padrão `z.preprocess` de `env.ts`).

## Review Focus

- `finish_reason = 'length'` com raciocínio `medium` deve virar 502 `VISION_ERROR` com `stage: 'response'`, nunca um resultado parcial.
- Prato sem referência de escala (foto fechada num item) deve trazer `confidence` menor, sem falhar.
- Panela ou travessa inteira não pode ser cortada para porção individual. A regra atual do prompt continua no v4.
- Trocar só o esforço de raciocínio não pode devolver o cache da outra configuração.
- Rollback para `v3` precisa reaproveitar as chaves de cache existentes.

---

### Task 1: Configuração e chave de cache

**Files:**
- Modify: `backend/src/shared/env.ts`
- Modify: `backend/src/modules/scanner/scanner.service.ts` (`analyzePhotoCore`)
- Modify: `backend/.env.example`, `docs/operacao-ia.md` (tabela de variáveis)
- Test: `backend/src/modules/scanner/scanner.service.test.ts`

**Interfaces:**
- Produces: `env.OPENAI_VISION_PROMPT: 'v3' | 'v4'`, `env.OPENAI_VISION_REASONING_EFFORT: 'low' | 'medium' | 'high'`
- Produces: `scannerCacheVersion(prompt, detail, effort): string` exportada de `scanner.service.ts`
- Produces: `SCANNER_ANALYSIS_VERSION_V4 = 'items-weight-alt-v4'` em `scanner.prompt.ts` (o texto do prompt v4 vem na Task 2)

- [ ] **Step 1: Testes** (no estilo dos testes de `OPENAI_VISION_DETAIL`):
  - `v3 + high + low mantém a chave items-weight-alt-v3:high`.
  - `v4 + high + medium gera chave diferente de v4 + high + low`.
  - `reasoning_effort e max_tokens seguem a configuração`: `medium` → `reasoning_effort: 'medium'`, `max_tokens: 8000`.
- [ ] **Step 2: Rodar e ver falhar** — `cd backend && npm test -- src/modules/scanner/scanner.service.test.ts`.
- [ ] **Step 3: Implementar.** Com `v3` e esforço `low`, a função devolve a chave atual; com `v3` e outro esforço, a chave atual + `` `:${effort}` `` (acrescente o teste `v3 + high + medium gera chave diferente de v3 + high + low`). Com `v4`, devolve `` `${SCANNER_ANALYSIS_VERSION_V4}:${detail}:${effort}` ``. Um mapa constante faz esforço → `max_tokens`.
- [ ] **Step 4: Rodar** — mesmo comando, mais `npx tsc --noEmit`. Esperado: PASS.
- [ ] **Step 5: Commit** — `feat(scanner): prompt e raciocínio da visão configuráveis`

### Task 2: Prompt v4 e `scaleReference`

**Files:**
- Modify: `backend/src/modules/scanner/scanner.prompt.ts`
- Modify: `backend/src/modules/scanner/scanner.schemas.ts`
- Modify: `backend/src/modules/scanner/scanner.service.ts` (escolha de prompt e response format por versão)
- Test: `backend/src/modules/scanner/scanner.service.test.ts`, `backend/src/modules/scanner/scanner.prompt.test.ts` (criar)

**Interfaces:**
- Consumes: `env.OPENAI_VISION_PROMPT` (Task 1)
- Produces: `VISION_SYSTEM_PROMPT_V4`
- Produces: `visionAnalysisSchemaV4 = visionAnalysisSchema.extend({ scaleReference: z.enum(['prato','talher','copo','embalagem','mao','recipiente','nenhuma']) })` e `visionAnalysisReadSchemaV4`, com `scaleReference` opcional e `'nenhuma'` como padrão

- [ ] **Step 1: Testes**:
  - `prompt v4 pede referência de escala, volume e densidade`: o texto contém `scaleReference`, `volume` e `densidade`, e mantém as regras de panela e travessa e de preparação misturada do v3.
  - `v4 envia o schema com scaleReference e v3 envia o schema atual` (inspecione `response_format.json_schema`).
  - `resposta v4 sem scaleReference é aceita`.
  - `scaleReference não aparece na resposta nem no cache gravado`.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Escrever o prompt v4.** Mantenha todas as regras do v3 e acrescente a seção `## PESO`, nesta ordem:
  1. Ache a referência de escala mais confiável visível e preencha `scaleReference`. Medidas típicas no Brasil: prato raso de 24–27 cm, prato de sobremesa de 18–20 cm, garfo de cerca de 19 cm, colher de sopa de cerca de 16 cm, copo americano de 190 ml, lata de 350 ml.
  2. Estime a área ocupada e a altura de cada item em relação à referência, e depois o volume em cm³ ou ml.
  3. Converta volume em gramas pela densidade típica do alimento preparado. Grão solto, como arroz, é menos denso que purê ou carne.
  4. Sem referência, use `scaleReference = 'nenhuma'` e `confidence` de no máximo 0,6.
  5. Não arredonde para 100, 150 ou 200 g por padrão: informe o valor estimado.
- [ ] **Step 4: Implementar a escolha por versão.** Monte o response format de cada versão uma vez no carregamento do módulo, como o `VISION_RESPONSE_FORMAT` atual.
- [ ] **Step 5: Rodar** — `npm test -- src/modules/scanner`. Esperado: PASS.
- [ ] **Step 6: Commit** — `feat(scanner): prompt v4 estima peso por referência de escala`

### Task 3: Variantes no avaliador e rodada de aceite

**Files:**
- Modify: `backend/scripts/scanner-vision-eval.ts`, `backend/scripts/run-scanner-vision-eval.ts`
- Test: `backend/scripts/scanner-vision-eval.test.ts`
- Create: `docs/qa/scanner-porcao/resultado-plano-2.md`

**Interfaces:**
- Consumes: `Variant`, `detailVariant` (Plano 1, Task 3); `scannerCacheVersion` (Task 1)
- Produces: variantes nomeadas `v3-low`, `v4-low`, `v4-medium` em `SCANNER_EVAL_VARIANTS`. Cada uma fixa prompt e esforço para a chamada.

- [ ] **Step 1: Teste** — `variante v4-medium envia prompt v4, reasoning medium e max_tokens 8000`.
- [ ] **Step 2: Implementar.** A variante troca a mensagem de sistema, o `response_format`, o `reasoning_effort` e o `max_tokens` no `apply`, sem mexer em `env`. O avaliador roda sem cache (`fakeFastify` sem linhas), como hoje.
- [ ] **Step 3: Rodar os testes.** Esperado: PASS. Commit: `feat(eval): variantes de prompt e raciocínio`.
- [ ] **Step 4: Rodada de aceite** (com chave real e o conjunto do protocolo): `AI_MODEL_SMOKE=1 SCANNER_EVAL_VARIANTS=v3-low,v4-low,v4-medium npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <fotos×3>`.
- [ ] **Step 5: Registrar** em `resultado-plano-2.md`, por variante no `holdout`: erro percentual médio de peso e de kcal, omissões, erros técnicos, p50 e p95 e custo médio. Escreva a recomendação contra o aceite da spec: ganho ≥ 20% no peso, erro técnico ≤ 2% e p95 ≤ 25 s. Sem o conjunto pronto, deixe a seção como "não medido" e mantenha o padrão `low`.
- [ ] **Step 6: Commit** — `docs(scanner): resultado da avaliação do prompt v4`
