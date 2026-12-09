# Plano 4 — Ajuste de porção no app e dica de captura

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deixar o usuário corrigir a porção em um toque (medida caseira ou fração) e orientar uma foto com escala melhor.

**Architecture:** Um componente `PortionAdjuster` dentro do modo de leitura do `ScanItemRow`. Ele só chama `onChange(id, { weightGrams })`, e o store já escala os nutrientes (`scaleScanPortion`). Uma linha de dica na `CaptureScreen`. Tudo é JavaScript (OTA).

**Tech Stack:** React Native, Expo, Zustand, Jest + Testing Library

**Spec:** [`docs/superpowers/specs/2026-12-09-scanner-precisao-porcao.md`](../specs/2026-12-09-scanner-precisao-porcao.md) — seção 4

**Depende de:** nada para os atalhos de fração. Os tipos `householdMeasure` vêm do Plano 3, Task 3. Se este plano sair antes, declare o campo opcional em `ScanItem` aqui.

## Global Constraints

- Nenhuma dependência nativa nova: tem que ir por OTA ([docs/ota-updates.md](../../ota-updates.md)).
- O ajuste respeita `isValidScanWeight` (0,1–5000 g). Valores fora dessa faixa não são aplicados.
- O ajuste não marca `reviewed`: o store só marca quando a patch traz um campo de `VALUE_KEYS`, e `weightGrams` não está lá.
- As frações são relativas a `baseWeightGrams` (peso da análise), não ao peso atual.
- Sem `weightGrams` (resultado legado), o ajuste não aparece.
- Textos em pt-BR e números com vírgula decimal; gramas arredondadas por `roundScanAmount`.

## Review Focus

- Medida caseira com `grams` e peso atual que não é múltiplo dela (usuário digitou 137 g): o seletor mostra a medida mais próxima em meia unidade, e o primeiro toque parte dela.
- O passo para baixo nunca chega a zero: o mínimo é meia medida, ou ½ nos atalhos.
- Item com valores impossíveis (`scanItemProblem`) não mostra o ajuste.
- Leitor de tela: botões com `accessibilityLabel` que diz a porção resultante ("Aumentar para 3 colheres de servir, 135 gramas").
- Trocar de alternativa depois de ajustar mantém a fração escolhida (regra atual de `chooseAlternative`).

---

### Task 1: `PortionAdjuster`

**Files:**
- Create: `app/src/features/scanner/components/PortionAdjuster.tsx`
- Create: `app/src/features/scanner/components/PortionAdjuster.test.tsx`
- Modify: `app/src/features/scanner/components/ScanItemRow.tsx` (modo de leitura, abaixo de `readMacros`)
- Modify: `app/src/shared/services/scanner.service.ts` (se o Plano 3 ainda não declarou `householdMeasure?`)
- Test: `app/src/features/scanner/components/ScanItemRow.test.tsx`

**Interfaces:**
- Produces: `PortionAdjuster({ weightGrams: number; baseWeightGrams: number | null; householdMeasure?: { label: string; grams: number } | null; onChangeWeight: (grams: number) => void })`
- Produces: `PORTION_FRACTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2]`

- [ ] **Step 1: Testes do componente**:
  - `com medida caseira mostra quantidade, rótulo e gramas`: `{ label: 'colher de servir', grams: 45 }` com 90 g → texto `2 colheres de servir · 90 g`.
  - `mais e menos andam meia medida`: `+` → `onChangeWeight(112.5)`; `−` a partir de 22,5 g fica desabilitado.
  - `peso fora do múltiplo arredonda para a meia medida mais próxima antes de andar`: 137 g com medida de 45 g → `+` chama `onChangeWeight(157.5)`.
  - `sem medida caseira mostra os 6 atalhos relativos ao peso da análise`: base 200 → `¾` chama `onChangeWeight(150)`, e o atalho igual ao peso atual aparece selecionado.
  - `atalho que passaria de 5000 g fica desabilitado`.
- [ ] **Step 2: Rodar e ver falhar** — `cd app && npm test -- --runInBand src/features/scanner/components/PortionAdjuster.test.tsx`.
- [ ] **Step 3: Implementar.** O plural do rótulo usa uma regra simples para a primeira palavra (`colher` → `colheres`, `concha` → `conchas`, `unidade` → `unidades`, `fatia` → `fatias`). Quantidades fracionárias aparecem como `1½`.
- [ ] **Step 4: Testes de integração na linha** (`ScanItemRow.test.tsx`):
  - `toque no ajuste chama onChange com { weightGrams } só`.
  - `ajuste não aparece com valuesError nem sem weightGrams`.
- [ ] **Step 5: Ligar o componente na linha e rodar** — `npm test -- --runInBand src/features/scanner`. Esperado: PASS.
- [ ] **Step 6: Commit** — `feat(scanner): ajuste rápido de porção por medida caseira ou fração`

### Task 2: Dica de captura

**Files:**
- Modify: `app/src/features/scanner/screens/CaptureScreen.tsx`
- Create: `app/src/features/scanner/screens/CaptureScreen.test.tsx`

**Interfaces:**
- Produces: texto fixo `CAPTURE_TIP = 'De cima, com o prato inteiro e um talher ao lado: assim a estimativa de peso fica melhor.'`

- [ ] **Step 1: Teste** — `mostra a dica de captura abaixo do título` (nativo e web).
- [ ] **Step 2: Rodar e ver falhar** — `npm test -- --runInBand src/features/scanner/screens/CaptureScreen.test.tsx`.
- [ ] **Step 3: Implementar** — um `Text` abaixo do título, com o estilo de texto secundário do tema (`colors.brandTextMuted`) e centralizado.
- [ ] **Step 4: Rodar** — mesmo comando, mais `npx tsc --noEmit`. Esperado: PASS.
- [ ] **Step 5: Conferência visual** — `npm run web -- --host 127.0.0.1`, abrir `http://127.0.0.1:3000/?preview=app` e checar a captura e a revisão de um item com e sem medida caseira em 375 px de largura.
- [ ] **Step 6: Commit** — `feat(scanner): dica de captura para melhorar a escala da foto`
