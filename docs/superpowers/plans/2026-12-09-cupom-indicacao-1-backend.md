# Cupom de indicação — Plano 1: backend

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** API do cupom de indicação: código por usuário, validação, resgate com crédito para os dois lados, teto mensal, push para quem indicou e controle no admin.

**Architecture:** Módulo novo `backend/src/modules/referrals/` no padrão de `credit-invites` (service com SQL do postgres.js, routes Zod). O resgate é uma transação que reaproveita `ensureWallet` e grava em `credit_welcome_claims` e `credit_ledger`, cujas constraints a migração `038` estende. Tudo atrás de `REFERRALS_ENABLED`.

**Tech Stack:** Fastify, fastify-type-provider-zod, postgres.js, Vitest (unitário com `fake-fastify`, integração com `TEST_DATABASE_URL`).

**Spec:** `docs/superpowers/specs/2026-12-09-cupom-indicacao.md`

## Global Constraints

- Recompensa: 75 unidades para cada lado (`REFERRAL_UNITS = 75`, igual a `CREDIT_POLICY.welcome_units`).
- Teto: 20 indicações recompensadas por quem indica, por mês do calendário em `America/Sao_Paulo` (`REFERRAL_MONTHLY_CAP = 20`).
- Código: `^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$`; entrada normalizada com `toUpperCase()` e remoção de espaços e hífens.
- Conta nova: `auth.users.created_at > now() - interval '7 days'`.
- Perfil completo: `profiles.height_cm`, `weight_kg` e `goal` não nulos.
- Chave: `REFERRALS_ENABLED` (`'true' | 'false'`, padrão `'false'`); desligada, toda rota de `/referrals` e `/admin/referrals` responde 404 `NOT_FOUND`, menos `GET /referrals/config`.
- Link: `REFERRAL_PUBLIC_URL` (https, padrão `https://app.caloriaoficial.com.br/convite`) + `?c={CODIGO}`.
- Texto de compartilhar, exato: `Tô usando o CalorIA pra contar calorias por foto. Usa meu cupom {CODIGO} e ganha 15 créditos: {LINK}`.
- Push e notificação, exato: `{PrimeiroNome} entrou pelo seu cupom: +15 créditos` (sem nome: `Alguém entrou pelo seu cupom: +15 créditos`).
- Erros e mensagens: exatamente a tabela "Erros do resgate e da validação" da spec.
- Migração aplicada à mão no SQL Editor; o código não detecta colunas (a chave fica desligada até a migração existir).

## Review Focus

1. Dois resgates simultâneos do mesmo usuário (toque duplo) → um só crédito para cada lado; o segundo devolve `granted: false` sem erro.
2. Quem indicou com 19 recompensas e dois indicados resgatando ao mesmo tempo → exatamente uma recompensa a mais; a outra indicação grava `referrer_rewarded = false`.
3. Resgate às 00:30 de 1º de janeiro em São Paulo (03:30 UTC) conta no mês novo; às 23:30 de 31/12 (02:30 UTC de 1º/1) conta em dezembro.
4. Cupom colado do WhatsApp com minúsculas, espaço ou hífen (`k7m-x3p `) → aceito como `K7MX3P`.
5. Quem indicou apagou a conta → o resgate do indicado falha com `REFERRAL_CODE_UNAVAILABLE` (o código some em cascata), sem erro 500.

---

### Task 1: Migração `038_referrals.sql`

**Files:**
- Create: `backend/supabase/migrations/038_referrals.sql`
- Test: `backend/supabase/migrations/038_referrals.test.ts`

**Interfaces:**
- Produces: tabelas `referral_codes(user_id uuid PK → auth.users ON DELETE CASCADE, code text UNIQUE, disabled_at timestamptz, created_at)` e `referrals(id uuid PK, referrer_id uuid → auth.users ON DELETE SET NULL, referred_id uuid UNIQUE → auth.users ON DELETE SET NULL, code text, month_key text CHECK ~ '^\d{4}-\d{2}$', referrer_rewarded boolean NOT NULL, created_at)`, índice `(referrer_id, month_key) WHERE referrer_rewarded`; `credit_welcome_claims.referral_id uuid UNIQUE → referrals(id)`, com `invite_id` agora nulo e CHECK de exatamente um dos dois; `credit_ledger.referral_id uuid → referrals(id)`, `UNIQUE(referral_id, kind)`, kinds `referral_bonus` e `referral_reward` com `units = 75`; `notifications.type` aceita `referral_reward`.

- [ ] **Step 1: Write the failing test** — no estilo de `037_foods_scanner_reference.test.ts` (lê o SQL como texto), assertivas:
  - o SQL cria `referral_codes` com `CHECK (code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$')`;
  - recria `credit_ledger_kind_check` com os 7 kinds atuais de `027_credit_purchases.sql` mais `'referral_bonus','referral_reward'`;
  - recria `credit_ledger_units_check` com as 5 cláusulas de `027` mais `(kind IN ('referral_bonus','referral_reward') AND units=75)`;
  - mantém `credit_ledger_subscription_ref_check` intacto (não o derruba);
  - `ALTER COLUMN invite_id DROP NOT NULL` em `credit_welcome_claims` e `CHECK ((invite_id IS NULL) <> (referral_id IS NULL))`;
  - recria `credit_ledger_immutable()` com a linha `OR NEW.referral_id IS DISTINCT FROM OLD.referral_id`;
  - recria a CHECK de `notifications.type` com `'referral_reward'` além dos 4 atuais;
  - habilita RLS e `REVOKE ALL … FROM PUBLIC,anon,authenticated` nas duas tabelas novas.
- [ ] **Step 2: Run** `cd backend && npx vitest run supabase/migrations/038_referrals.test.ts` — Expected: FAIL (arquivo não existe).
- [ ] **Step 3: Write the migration.** Copie o corpo atual de `credit_ledger_immutable()` de `026_subscriptions.sql:95-109` e acrescente a linha do `referral_id`. A CHECK de `notifications.type` de `010` tem nome gerado: localize e derrube por lookup em `pg_constraint`, como `20261023120000_credit_grants_unlimited.sql:4-9`. Tudo com `IF NOT EXISTS` / `DROP … IF EXISTS` para reaplicar sem erro.
- [ ] **Step 4: Run** o teste — Expected: PASS. Se `TEST_DATABASE_URL` existir, rode também `npx vitest run src/modules/credits` para provar que a migração aplica sobre as anteriores.
- [ ] **Step 5: Commit** `feat(referrals): migração 038 com cupons, indicações e extrato`.

### Task 2: Regras puras e configuração

**Files:**
- Create: `backend/src/modules/referrals/referral-policy.ts`
- Test: `backend/src/modules/referrals/referral-policy.test.ts`
- Modify: `backend/src/shared/env.ts` (perto de `CREDIT_INVITES_ENABLED`), `backend/.env.example`

**Interfaces:**
- Produces: `REFERRAL_UNITS = 75`, `REFERRAL_MONTHLY_CAP = 20`, `REFERRAL_CODE_ALPHABET`, `normalizeReferralCode(raw: string): string | null` (null se não casar o padrão depois de normalizar), `generateReferralCode(random?: (n: number) => Buffer): string`, `referralMonthKey(at: Date): string` (`YYYY-MM` em São Paulo), `referralLink(code: string): string`, `referralShareText(code: string): string`, `referralRewardMessage(fullName: string | null): string`; env `REFERRALS_ENABLED: boolean`, `REFERRAL_PUBLIC_URL: string`.

- [ ] **Step 1: Write the failing tests:**
  - `normalizeReferralCode(' k7m-x3p ')` → `'K7MX3P'`; `'K7MX30'` (tem 0) → `null`; `'ABC'` → `null`.
  - `generateReferralCode()` 1000 vezes casa `^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$`.
  - `referralMonthKey(new Date('2027-01-01T02:30:00Z'))` → `'2026-12'`; `new Date('2027-01-01T03:30:00Z')` → `'2027-01'`.
  - `referralLink('K7MX3P')` → `'https://app.caloriaoficial.com.br/convite?c=K7MX3P'` com o env padrão.
  - `referralShareText('K7MX3P')` → o texto exato das Global Constraints com esse link.
  - `referralRewardMessage('Ana Paula Souza')` → `'Ana entrou pelo seu cupom: +15 créditos'`; `referralRewardMessage(null)` e `('  ')` → `'Alguém entrou pelo seu cupom: +15 créditos'`.
- [ ] **Step 2: Run** `npx vitest run src/modules/referrals/referral-policy.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** `generateReferralCode` usa `crypto.randomBytes` e rejeição de bytes ≥ 224 (7 × 32) para não enviesar o alfabeto de 32. `referralMonthKey` usa `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })`. Env no mesmo formato de `CREDIT_INVITES_ENABLED` e `INVITE_PUBLIC_URL` (https obrigatório).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(referrals): regras do cupom e configuração`.

### Task 3: Serviço — código, validação e resgate

**Files:**
- Create: `backend/src/modules/referrals/referrals.service.ts`, `backend/src/modules/referrals/referrals.errors.ts`
- Test: `backend/src/modules/referrals/referrals.integration.test.ts` (padrão de `credits.integration.test.ts`: `TEST_DATABASE_URL`, aplica as migrações em ordem)

**Interfaces:**
- Consumes: Task 2; `ensureWallet(tx, userId)` de `credits.service.ts`.
- Produces:
  - `assertReferralsEnabled(): void` (404 `NOT_FOUND` como `assertInvitesEnabled`).
  - `getOrCreateReferralCode(f, userId): Promise<{ code: string; disabled: boolean }>` — `INSERT … ON CONFLICT (user_id) DO NOTHING`, até 5 tentativas em colisão de `code`.
  - `checkReferralCode(f, userId, raw): Promise<{ valid: true; code: string }>` — as mesmas recusas do resgate, menos perfil incompleto.
  - `redeemReferral(f, userId, raw): Promise<{ granted: boolean; grant_units: 75; referrer_rewarded: boolean; balance_units: number; available_units: number }>`.
  - `ReferralError` registrado por `registerReferralErrors(f)` com os códigos e mensagens da spec.

- [ ] **Step 1: Write the failing integration tests** (um `it` por linha):
  - código inexistente e código desativado → 410 `REFERRAL_CODE_UNAVAILABLE`.
  - o próprio código → 422 `REFERRAL_SELF`.
  - conta com `created_at` de 8 dias atrás → 409 `REFERRAL_ACCOUNT_NOT_NEW`.
  - conta que já resgatou convite de admin → 409 `WELCOME_ALREADY_CLAIMED`; e o inverso: depois do cupom, `redeemInvite` devolve 409 `WELCOME_ALREADY_CLAIMED`.
  - perfil sem `goal` → 409 `REFERRAL_PROFILE_INCOMPLETE` no resgate, mas `checkReferralCode` passa.
  - resgate válido: indicado e quem indicou ganham +75 cada (`balance_units` = 150 para ambos, contando as boas-vindas automáticas de 75), extrato com `referral_bonus` e `referral_reward`, `referrals.month_key` do mês de São Paulo.
  - repetir o mesmo resgate → `granted: false`, saldos iguais (Review Focus 1, também com `Promise.all` de dois resgates).
  - com 20 indicações recompensadas no mês, a 21ª grava `referrer_rewarded = false`, o indicado ganha e quem indicou não (Review Focus 2: 19 recompensas + dois resgates em `Promise.all` → total 20).
  - código `' k7m-x3p '` resgata o cupom `K7MX3P` (Review Focus 4).
  - quem indicou apagou a conta → 410 (Review Focus 5).
  - `REFERRALS_ENABLED=false` → 404 nas três funções.
- [ ] **Step 2: Run** `TEST_DATABASE_URL=… npx vitest run src/modules/referrals` — Expected: FAIL.
- [ ] **Step 3: Implement `redeemReferral`.** Ordem dentro de `f.db.begin`: normaliza; `ensureWallet` e trava a carteira do indicado; busca o código com `FOR UPDATE` (trava o cupom de quem indicou; é isso que serializa o teto); recusas na ordem da tabela da spec; se já existe `credit_welcome_claims` com `referral_id` desta mesma indicação, devolve `granted: false`; `ensureWallet` de quem indicou; conta recompensas do `month_key`; insere `referrals`, `credit_welcome_claims(user_id, referral_id)`, soma 75 na carteira e grava o extrato de cada lado. `checkReferralCode` reaproveita as mesmas consultas sem escrever.
- [ ] **Step 4: Run** — Expected: PASS; `npx vitest run src/modules/credit-invites src/modules/credits` continua verde.
- [ ] **Step 5: Commit** `feat(referrals): resgate do cupom com teto mensal`.

### Task 4: Rotas, resumo e aviso para quem indicou

**Files:**
- Create: `backend/src/modules/referrals/referrals.routes.ts`, `backend/src/modules/referrals/referrals.schemas.ts`, `backend/src/modules/referrals/referral-notify.ts`
- Modify: `backend/src/server.ts` (registrar em `/referrals`, junto de `/credit-invites`), `backend/src/modules/notifications/notifications.schemas.ts` (tipo `referral_reward`)
- Test: `backend/src/modules/referrals/referrals.routes.test.ts`, `backend/src/modules/referrals/referral-notify.test.ts`

**Interfaces:**
- Consumes: Task 3; `createNotification` de `notifications.service.ts`; `createExpoPushClient` de `push/push.client.ts`; tabela `push_devices` (`disabled_at IS NULL`).
- Produces (contrato do app no Plano 2):
  - `GET /referrals/config` (sem login, sempre disponível) → `{ enabled: boolean, rewardCredits: 15 }`.
  - `GET /referrals/me` (JWT) → `{ code, url, shareText, monthlyCap: 20, rewardedThisMonth, totals: { joined, rewarded, earnedCredits }, referrals: { firstName: string | null, createdAt: string, rewarded: boolean }[] }` (50 mais recentes; `earnedCredits = rewarded × 15`).
  - `POST /referrals/check` (JWT, body `{ code: string }`) → `{ valid: true, code }`.
  - `POST /referrals/redeem` (JWT, body `{ code: string }`) → resultado de `redeemReferral`.
  - `notifyReferrer(f, { referrerId, referredId, referredName }): Promise<void>` — nunca lança.
- [ ] **Step 1: Write the failing tests:**
  - rotas com `fake-fastify`: `config` responde com a chave desligada; `me`, `check` e `redeem` exigem JWT e dão 404 com a chave desligada; body com `code` de mais de 32 caracteres → 400; rate limit `{ max: 10, timeWindow: '1 minute' }` em `check` e `redeem`.
  - `me` de quem nunca abriu cria o código (Q19) e devolve `url` e `shareText` das Global Constraints.
  - `redeem` com `referrer_rewarded: true` chama `notifyReferrer` uma vez; com `false` ou `granted: false`, não chama.
  - `notifyReferrer` grava a notificação `referral_reward` com a mensagem de `referralRewardMessage`, envia uma mensagem Expo por aparelho ativo com `data: { type: 'referral_reward' }`, e não lança quando o push falha (cliente fake que rejeita).
- [ ] **Step 2: Run** `npx vitest run src/modules/referrals` — Expected: FAIL.
- [ ] **Step 3: Implement.** A rota `redeem` chama `notifyReferrer` com `void … .catch(log)` depois da resposta pronta, sem aguardar. O primeiro nome vem de `profiles.full_name`, primeira palavra.
- [ ] **Step 4: Run** — Expected: PASS; `npx tsc --noEmit` limpo.
- [ ] **Step 5: Commit** `feat(referrals): rotas do cupom e push para quem indicou`.

### Task 5: Admin — lista e desativação

**Files:**
- Create: `backend/src/modules/admin/admin-referrals.service.ts`
- Modify: `backend/src/modules/admin/admin.routes.ts`, `backend/src/modules/admin/admin.schemas.ts`
- Test: `backend/src/modules/admin/admin.integration.test.ts` (novo `describe`)

**Interfaces:**
- Consumes: Task 3 (`assertReferralsEnabled`), a guarda de admin existente em `admin.routes.ts`.
- Produces:
  - `GET /admin/referrals?limit=` (padrão 100, máximo 200) → `{ items: { userId, name, email, code, disabled: boolean, joined, rewarded, capped, earnedCredits }[] }`, ordenado por `joined` desc.
  - `POST /admin/referrals/:userId/disable` e `/enable` → `{ code, disabled }`; 404 se o usuário não tem código.
- [ ] **Step 1: Write the failing tests:** não admin → 404; a lista agrega `joined` (todas as indicações), `rewarded` e `capped` (`referrer_rewarded = false`); desativar faz o próximo resgate dar 410 e não mexe em saldos já concedidos; reativar volta a aceitar.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** no padrão de `admin-invites.service.ts`.
- [ ] **Step 4: Run** `npx vitest run src/modules/admin src/modules/referrals` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(admin): indicações por usuário e desativação de cupom`.

### Task 6: Documentação de operação

**Files:**
- Modify: `docs/operacao-ia.md` ou o doc de créditos existente mais próximo (`docs/` com "créditos"), `backend/.env.example`

- [ ] **Step 1:** Acrescentar a seção "Cupom de indicação": aplicar `038_referrals.sql`, conferir `CREDITS_ENFORCEMENT_ENABLED` em produção, ligar `REFERRALS_ENABLED=true` na Vercel e refazer o deploy, rollback (tirar a chave), e a consulta de acompanhamento:
  ```sql
  SELECT month_key, count(*) AS indicacoes,
         count(*) FILTER (WHERE referrer_rewarded) AS recompensadas
  FROM referrals GROUP BY month_key ORDER BY month_key DESC;
  ```
- [ ] **Step 2: Run** `cd backend && npx vitest run && npx tsc --noEmit` — Expected: tudo verde.
- [ ] **Step 3: Commit** `docs(referrals): como ligar e acompanhar o cupom`.
