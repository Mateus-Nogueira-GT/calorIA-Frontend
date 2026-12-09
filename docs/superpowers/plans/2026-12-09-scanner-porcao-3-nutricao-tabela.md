# Plano 3 — Nutrição pela tabela de referência

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quando o alimento e o preparo estão na tabela, calcular calorias, macros e fibra pela TACO × peso estimado, e devolver ao app uma medida caseira do item.

**Architecture:** A tabela `foods` ganha `scanner_key` e recebe dados transcritos de fonte. O backend carrega a referência (com cache em memória), oferece as chaves ao modelo como enum no Structured Outputs e recalcula os nutrientes dos itens com chave. A resposta ganha campos opcionais.

**Tech Stack:** Fastify, Zod, postgres.js, OpenAI SDK via OpenRouter, Vitest

**Spec:** [`docs/superpowers/specs/2026-12-09-scanner-precisao-porcao.md`](../specs/2026-12-09-scanner-precisao-porcao.md) — seção 3

**Depende de:** Plano 2 (prompt v4 e `scannerCacheVersion`). Plano 1, Task 3 para medir.

## Global Constraints

- A semente de hoje (`009_seed_foods.sql`) tem 35 linhas, sem fibra nem medida caseira, e não se sabe se foi aplicada em produção. Este plano não depende dela.
- Valores por 100 g: TACO, 4ª ed. revisada e ampliada (NEPA/UNICAMP, 2011), com o número do alimento em `external_id`. Medida caseira: IBGE, *Pesquisa de Orçamentos Familiares 2008–2009: Tabela de Medidas Referidas para os Alimentos Consumidos no Brasil* (2011), com o código do alimento no IBGE citado no comentário da linha. A fonte é pública; o livro de Pinheiro et al. não está disponível de forma aberta. Nada vem de memória nem do modelo. Item sem correspondente na TACO fica fora; item sem medida inequívoca no IBGE fica com `serving_label` nulo.
- As colunas `serving_label` e `serving_size_g` (de `002_foods.sql`) guardam a medida caseira. Só valem com `serving_label` não nulo.
- Migração manual `037`. Sem `foods.scanner_key`, ou sem nenhuma linha com chave, o scanner funciona exatamente como no Plano 2.
- A chave de cache inclui uma impressão da referência (hash de chaves e valores). Editar a tabela invalida o cache.
- Na resposta, campos novos e opcionais: `nutritionSource?: 'table' | 'ai'`, `householdMeasure?: { label: string; grams: number }`. Alternativas continuam com os valores do modelo.
- Com `OPENAI_VISION_PROMPT=v3`, a referência não é usada.

## Review Focus

- Modelo devolve uma chave fora da lista (fallback sem Structured Outputs): o item fica com os valores do modelo e `nutritionSource: 'ai'`.
- Chave certa e peso de panela (2–6 kg): o recálculo passa pelo `sanitizeVisionResult` com o mesmo teto do item.
- Referência carregada uma vez e o banco cai depois: segue com a lista em memória. Falha na primeira carga: segue sem referência.
- O cache antigo (Plano 2) não pode ser lido como se tivesse `nutritionSource`.
- Alimento parecido mas de outro preparo (frango frito × grelhado): o prompt exige `null`, e um teste de prompt fixa a regra.

---

### Task 1: Dados da tabela de referência

**Files:**
- Create: `backend/supabase/migrations/037_foods_scanner_reference.sql`
- Create: `backend/supabase/migrations/037_foods_scanner_reference.test.ts`

**Interfaces:**
- Produces: `foods.scanner_key TEXT UNIQUE` e linhas com `scanner_key`, `name`, `source='TACO'`, `external_id`, `calories`, `protein_g`, `carbs_g`, `fat_g`, `fiber_g`, `serving_label`, `serving_size_g`

- [ ] **Step 1: Teste do arquivo** (lê o SQL e extrai as tuplas do `INSERT`):
  - `toda linha tem scanner_key snake_case único, external_id e fiber_g`.
  - `kcal confere com 4/4/9 dentro de 20%` (álcool e fibra explicam o resto).
  - `serving_label e serving_size_g vêm juntos e serving_size_g fica entre 5 e 500`.
- [ ] **Step 2: Rodar e ver falhar** — `cd backend && npm test -- supabase/migrations/037_foods_scanner_reference.test.ts`. Se a configuração do vitest não incluir `supabase/`, acrescente o padrão em `vitest.config.ts`.
- [ ] **Step 3: Escrever a migração.** Use `ADD COLUMN IF NOT EXISTS scanner_key` com índice único, e depois `INSERT … ON CONFLICT (name) DO UPDATE` para cobrir as linhas da 009 de mesmo nome. Alvo de cobertura (chave → descrição da TACO a procurar):
  - Cereais e massas: `arroz_branco_cozido`, `arroz_integral_cozido`, `macarrao_cozido`, `cuscuz_milho`, `farofa`, `tapioca`, `pao_frances`, `pao_forma`, `pao_de_queijo`.
  - Leguminosas: `feijao_carioca_cozido`, `feijao_preto_cozido`, `lentilha_cozida`, `grao_de_bico_cozido`.
  - Carnes e ovos: `frango_peito_grelhado`, `frango_coxa_assada`, `frango_empanado_frito`, `patinho_grelhado`, `contra_file_grelhado`, `alcatra_grelhada`, `carne_moida_refogada`, `linguica_grelhada`, `lombo_porco_assado`, `bisteca_porco_frita`, `hamburguer_grelhado`, `tilapia_grelhada`, `salmao_grelhado`, `sardinha_frita`, `ovo_cozido`, `ovo_frito`.
  - Tubérculos: `batata_cozida`, `batata_frita`, `pure_batata`, `batata_doce_cozida`, `mandioca_cozida`, `mandioca_frita`.
  - Hortaliças: `alface`, `tomate`, `cenoura_crua`, `cenoura_cozida`, `brocolis_cozido`, `abobrinha_refogada`, `couve_refogada`, `beterraba_cozida`.
  - Lácteos: `mucarela`, `queijo_minas_frescal`, `iogurte_natural`, `presunto`.
  - Frutas: `banana_prata`, `maca`, `mamao_papaia`, `laranja`, `manga`, `melancia`, `abacate`.
  - Salgados: `coxinha_frita`, `pastel_carne_frito`, `pizza_mucarela`.

  Item sem correspondente na fonte fica fora e vai listado no corpo do PR.
- [ ] **Step 4: Rodar** — mesmo comando. Esperado: PASS.
- [ ] **Step 5: Commit** — `feat(foods): tabela de referência do scanner com TACO e medidas caseiras`

### Task 2: Carga da referência

**Files:**
- Create: `backend/src/modules/scanner/scanner.reference.ts`
- Create: `backend/src/modules/scanner/scanner.reference.test.ts`

**Interfaces:**
- Produces: `type ReferenceFood = { key: string; name: string; per100g: { calories: number; protein: number; carbs: number; fat: number; fiber: number }; household: { label: string; grams: number } | null }`
- Produces: `loadReferenceFoods(fastify): Promise<{ foods: ReferenceFood[]; fingerprint: string }>`, com cache de 10 min em memória e `fingerprint` = sha256 curto de chaves e valores
- Produces: `nutritionFor(food: ReferenceFood, weightGrams: number)` → `{ calories, protein, carbs, fat, fiber }`
- Produces: `__resetReferenceFoodsCache(): void`

- [ ] **Step 1: Testes**:
  - `sem coluna scanner_key → lista vazia, sem erro` (a detecção usa `information_schema`).
  - `erro na consulta → lista vazia e log warn`.
  - `segunda chamada em 10 min não consulta o banco`.
  - `erro depois de uma carga boa mantém a lista anterior`.
  - `nutritionFor escala por peso`: 128 kcal/100 g × 250 g → 320.
  - `fingerprint muda quando um valor muda`.
- [ ] **Step 2: Rodar e ver falhar** — `npm test -- src/modules/scanner/scanner.reference.test.ts`.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar.** Esperado: PASS. Commit: `feat(scanner): carrega a tabela de referência de alimentos`

### Task 3: Chave de referência na análise e recálculo

**Files:**
- Modify: `backend/src/modules/scanner/scanner.schemas.ts`
- Modify: `backend/src/modules/scanner/scanner.prompt.ts`
- Modify: `backend/src/modules/scanner/scanner.service.ts`
- Modify: `app/src/shared/services/scanner.service.ts` (só tipos: `nutritionSource?`, `householdMeasure?`)
- Test: `backend/src/modules/scanner/scanner.service.test.ts`, `backend/src/modules/scanner/scanner.routes.test.ts`

**Interfaces:**
- Consumes: `loadReferenceFoods`, `nutritionFor` (Task 2); `scannerCacheVersion`, `visionAnalysisSchemaV4` e o prompt v4 (Plano 2)
- Produces: `buildVisionAnalysisSchemaWithReference(keys: [string, ...string[]])`, que estende o item v4 com `referenceKey: z.enum(keys).nullable()`
- Produces: `scannerCacheVersion(prompt, detail, effort, fingerprint?: string)`; sem `fingerprint`, devolve exatamente a chave do Plano 2
- Produces: `referencePromptSection(foods: ReferenceFood[]): string`, com uma linha `chave — nome` por alimento
- Produces: em `scanItemSchema`, `nutritionSource: z.enum(['table','ai']).optional()` e `householdMeasure: z.object({ label: z.string(), grams: z.number().positive() }).optional()`; o `cacheSchema` passa a `version: 3` com os dois campos

- [ ] **Step 1: Testes**:
  - `item com referenceKey válida usa a tabela × peso`: chave `arroz_branco_cozido`, 250 g, modelo diz 500 kcal → resposta com 320 kcal, `nutritionSource: 'table'` e a `householdMeasure` da linha.
  - `referenceKey null mantém os valores do modelo com nutritionSource ai`.
  - `referenceKey desconhecida é tratada como null`.
  - `sem referência carregada envia o schema v4 sem referenceKey e a mesma chave de cache do Plano 2`.
  - `chave de cache inclui o fingerprint`.
  - `cache version 2 do Plano 2 não é lido como version 3` (gera nova chamada).
  - `prompt exige null quando o preparo difere`: a seção contém "mesmo preparo" e "caso contrário, null".
  - Rota: `resposta inclui nutritionSource e householdMeasure e continua válida no scanResponseSchema`.
- [ ] **Step 2: Rodar e ver falhar** — `npm test -- src/modules/scanner`.
- [ ] **Step 3: Implementar.** Memorize o response format por `fingerprint`. O recálculo vem antes do `sanitizeVisionResult` e usa o mesmo teto. `confidence` e `alternatives` não mudam.
- [ ] **Step 4: Rodar** — `npm test -- src/modules/scanner`, `npx tsc --noEmit` no backend e `cd app && npx tsc --noEmit`. Esperado: PASS.
- [ ] **Step 5: Commit** — `feat(scanner): nutrientes pela tabela TACO quando o alimento é reconhecido`

### Task 4: Medir e documentar

**Files:**
- Create: `docs/qa/scanner-porcao/resultado-plano-3.md`
- Modify: `docs/operacao-ia.md`

- [ ] **Step 0: Referência no avaliador.** O avaliador roda com `fakeFastify([])`, sem linhas de banco, então nunca acharia a tabela. Faça `runAttempt` aceitar as linhas de `foods` (lidas de um JSON exportado da tabela, caminho em `SCANNER_EVAL_REFERENCE`) e devolvê-las nas consultas de `loadReferenceFoods`; sem a variável, comporta-se como hoje. Teste: `com SCANNER_EVAL_REFERENCE o item com chave usa a tabela`.
- [ ] **Step 1: Rodar o avaliador** com a configuração vencedora do Plano 2, com e sem `SCANNER_EVAL_REFERENCE` (duas rodadas, chamadas `fotos × 1`). Registre o erro percentual de kcal e de peso, as omissões e a fração de itens com `nutritionSource: 'table'`.
- [ ] **Step 2: Documentar em `operacao-ia.md`**: ordem de aplicação da `037`, o que acontece sem ela, como incluir um alimento (fonte e `external_id` obrigatórios) e o fato de que o cache se renova sozinho pelo `fingerprint`.
- [ ] **Step 3: Commit** — `docs(scanner): resultado e operação da tabela de referência`
