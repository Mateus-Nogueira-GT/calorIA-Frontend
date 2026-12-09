# Cupom de indicação — Plano 2: app

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No app: capturar o cupom do link, oferecer o cupom no fim do ProfileSetup e resgatá-lo, mostrar a tela "Indique e ganhe", a página web para quem não tem o app e a aba de indicações no admin.

**Architecture:** Feature nova `app/src/features/referrals/` (service, store persistido, telas), no padrão de `features/invites`. O ProfileSetup ganha um passo final `coupon`, que só existe quando `GET /referrals/config` diz `enabled`. O resgate roda depois do `PUT /users/me/profile` e antes do `setToken`, com o mesmo `pendingAuth`.

**Tech Stack:** React Native/Expo, Zustand com `persist` (`kvStorage`), React Navigation, Jest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-09-cupom-indicacao.md`
**Depende de:** Plano 1 (contrato de `/referrals/*` e `/admin/referrals*`, Task 4 e Task 5 de lá).

## Global Constraints

- Na interface o nome é **"cupom"**; a tela se chama **"Indique e ganhe"**.
- Código: `^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$`; o app normaliza com maiúsculas e sem espaços nem hífens antes de mandar.
- Link aceito: `https://<qualquer host>/convite?c=CODIGO` (com ou sem barra final) e `caloria://convite?c=CODIGO`. O convite de admin continua no fragmento `#token` e não pode quebrar.
- Chave desligada (`GET /referrals/config` → `enabled: false`, ou erro de rede): sem passo de cupom, sem entrada para "Indique e ganhe", sem aba no admin.
- Falha no resgate nunca impede concluir o cadastro.
- Textos fixos:
  - pergunta sem link: `Tem um cupom de indicação? Se tiver, me manda aqui.` com a opção `Não tenho cupom`.
  - pergunta com link: `Você chegou com o cupom {CODIGO}. Quer usar?` com as opções `Usar {CODIGO}` e `Não usar`.
  - recusa: a mensagem do servidor seguida de ` Me manda outro cupom ou toque em "Seguir sem cupom".`, com a opção `Seguir sem cupom`.
  - teto: `Este mês: {N} de 20 indicações com crédito`.
- Lojas: `APP_STORE_URL` e `PLAY_STORE_URL` hoje em `InviteScreen.tsx:11-12`; mover para `app/src/shared/constants/stores.ts` e importar dos dois lugares.

## Review Focus

1. Usuário abre o link com o app fechado, faz login com Google (pula o Register) → o passo do cupom aparece já com o código.
2. Usuário recusa o cupom do link (`Não usar`) → nada é resgatado e o código pendente é apagado, para não reaparecer.
3. Rede cai no `POST /referrals/redeem` depois do perfil salvo → o cadastro conclui, aparece um aviso curto e o código pendente fica guardado para nova tentativa só se o erro foi de rede (não para 409/410/422).
4. Link do convite de admin (`/convite#<43 chars>`) aberto depois desta mudança → continua abrindo o InviteScreen, sem virar cupom.
5. Código colado com minúsculas ou espaços (`k7m x3p`) no chat → aceito como `K7MX3P`.

---

### Task 1: Service, store e captura do link

**Files:**
- Create: `app/src/shared/services/referrals.service.ts`, `app/src/features/referrals/store.ts`, `app/src/shared/constants/stores.ts`
- Modify: `app/src/navigation/RootNavigator.tsx` (função `receive`, perto da linha 171), `app/src/features/invites/screens/InviteScreen.tsx` (importar as lojas)
- Test: `app/src/shared/services/referrals.service.test.ts`, `app/src/features/referrals/store.test.ts`

**Interfaces:**
- Produces:
  - `referralsService.config(): Promise<{ enabled: boolean; rewardCredits: number }>` — erro vira `{ enabled: false, rewardCredits: 15 }`.
  - `referralsService.me(): Promise<ReferralSummary>` (tipo igual ao `GET /referrals/me` do Plano 1), `check(code): Promise<{ valid: true; code: string }>`, `redeem(code): Promise<RedeemResult>`.
  - `referralErrorMessage(error: unknown): string | null` — a `message` do corpo para 409/410/422; `null` para erro de rede.
  - `normalizeReferralCode(raw: string): string | null` (mesma regra do backend).
  - `referralCodeFromURL(url: string): string | null`.
  - `useReferralStore` persistido em `caloria:pending-referral` com `{ code: string | null; hydrated: boolean; setCode(code: string | null): void }`.
- [ ] **Step 1: Write the failing tests:**
  - `referralCodeFromURL('https://app.caloriaoficial.com.br/convite?c=k7mx3p')` → `'K7MX3P'`; `'…/convite/?c=K7MX3P'` → `'K7MX3P'`; `'caloria://convite?c=K7MX3P'` → `'K7MX3P'`; `'…/convite#' + 'a'.repeat(43)` → `null` (Review Focus 4); `'…/outra?c=K7MX3P'` → `null`; `'…/convite?c=K7MX30'` → `null`.
  - `normalizeReferralCode('k7m x3p')` → `'K7MX3P'` (Review Focus 5).
  - `config()` com a rede falhando → `{ enabled: false, rewardCredits: 15 }`.
  - `referralErrorMessage` de um 410 com `{ message: 'Cupom inválido ou desativado.' }` → essa mensagem; de um erro sem `response` → `null`.
- [ ] **Step 2: Run** `cd app && npx jest src/features/referrals src/shared/services/referrals.service.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Em `receive`, testar `inviteTokenFromURL` primeiro e só depois `referralCodeFromURL`; o cupom só grava `useReferralStore.setCode`, sem abrir tela. No web, limpar `?c=` da barra com `history.replaceState` como já é feito para o convite.
- [ ] **Step 4: Run** — Expected: PASS; `npx jest src/navigation src/features/invites` continua verde.
- [ ] **Step 5: Commit** `feat(referrals): captura do cupom pelo link`.

### Task 2: Passo do cupom no ProfileSetup e resgate

**Files:**
- Modify: `app/src/features/auth/screens/ProfileSetupScreen.tsx` (`Step`, `STEPS`, `QUESTIONS`, `OPTIONS`, `commitAnswer`, `submitProfile`)
- Test: `app/src/features/auth/screens/ProfileSetupScreen.test.tsx`

**Interfaces:**
- Consumes: Task 1.
- Produces: passo `'coupon'` depois de `'gender'`, só quando `config().enabled`; o valor do passo é o código normalizado ou `''` (sem cupom).
- [ ] **Step 1: Write the failing tests** (com `referralsService` mockado):
  - `enabled: false` → depois de `gender` o perfil é enviado direto, sem pergunta de cupom (comportamento de hoje).
  - `enabled: true` sem código pendente → aparece `Tem um cupom de indicação? Se tiver, me manda aqui.`; tocar `Não tenho cupom` envia o perfil e não chama `redeem`.
  - código pendente `K7MX3P` → aparece `Você chegou com o cupom K7MX3P. Quer usar?`; `Usar K7MX3P` chama `check('K7MX3P')`, depois `profileSetup`, depois `redeem('K7MX3P')`, nessa ordem, e só então `setToken` (Review Focus 1).
  - `Não usar` → não chama `redeem` e `useReferralStore` fica com `code: null` (Review Focus 2).
  - digitar `k7m x3p` → `check('K7MX3P')` (Review Focus 5).
  - `check` recusa com 422 → o coach mostra a mensagem do servidor + ` Me manda outro cupom ou toque em "Seguir sem cupom".`; `Seguir sem cupom` conclui sem `redeem`.
  - `redeem` falha com erro de rede → o cadastro conclui (`setProfileComplete(true)`), o código pendente continua guardado e um `Alert` diz `Não deu para aplicar o cupom agora. Seu cadastro foi concluído.`; com 409 o código pendente é apagado (Review Focus 3).
- [ ] **Step 2: Run** `npx jest src/features/auth/screens/ProfileSetupScreen.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement.** O `config()` é buscado ao montar a tela, em paralelo com o chat; se ainda não respondeu quando `gender` terminar, aguarde a resposta (com o indicador de "digitando" do coach). `validateStep('coupon', raw)` só normaliza; a checagem no servidor é assíncrona dentro de `commitAnswer`. O resgate fica num `try` próprio dentro de `submitProfile`, depois de `authService.profileSetup` e antes de `setToken`.
- [ ] **Step 4: Run** — Expected: PASS, com os testes antigos do ProfileSetup verdes.
- [ ] **Step 5: Commit** `feat(referrals): cupom no fim do cadastro`.

### Task 3: Tela "Indique e ganhe" e entradas

**Files:**
- Create: `app/src/features/referrals/screens/ReferralScreen.tsx`, `app/src/features/referrals/useReferralsEnabled.ts`
- Modify: `app/src/navigation/RootNavigator.tsx` e `app/src/navigation/types.ts` (rota `Referral`), `app/src/features/profile/screens/ProfileScreen.tsx`, `app/src/features/credits/screens/CreditsScreen.tsx`
- Test: `app/src/features/referrals/screens/ReferralScreen.test.tsx`, testes existentes de `ProfileScreen` e `CreditsScreen`

**Interfaces:**
- Consumes: `referralsService.me()`, `config()`.
- Produces: `useReferralsEnabled(): boolean` (cache em memória por sessão); rota `Referral` sem parâmetros.
- [ ] **Step 1: Write the failing tests:**
  - mostra o código grande, `Copiar cupom` (copia o código com `expo-clipboard`, já usado no app; se não houver, `Clipboard` de `react-native`), `Compartilhar` chamando `Share.share({ message: shareText })`.
  - mostra `Entraram: {joined}`, `Com crédito: {rewarded}`, `Você ganhou: {earnedCredits} créditos` e `Este mês: {rewardedThisMonth} de 20 indicações com crédito`.
  - lista os indicados pelo primeiro nome com `+15 créditos` ou `Sem crédito (teto do mês)`; `firstName: null` aparece como `Conta excluída`.
  - lista vazia: `Ninguém entrou pelo seu cupom ainda. Compartilhe para ganhar 15 créditos por pessoa.`
  - erro ao carregar: estado de erro com `Tentar de novo`.
  - `ProfileScreen` e `CreditsScreen` mostram a linha `Indique e ganhe` só com `useReferralsEnabled() === true`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** com os componentes compartilhados (`Button`, `ErrorState`, `screenShellStyle`) e o tema existente; layout de uma coluna com o cupom no topo, ações, números e lista.
- [ ] **Step 4: Run** `npx jest src/features/referrals src/features/profile src/features/credits` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(referrals): tela Indique e ganhe`.

### Task 4: Página web para quem não tem o app

**Files:**
- Create: `app/src/features/referrals/screens/ReferralLandingScreen.tsx`
- Modify: `app/src/navigation/RootNavigator.tsx`
- Test: `app/src/features/referrals/screens/ReferralLandingScreen.test.tsx`

**Interfaces:**
- Consumes: `useReferralStore` (Task 1), `stores.ts`.
- Produces: no web, sem sessão e com cupom pendente, o RootNavigator mostra a landing em vez da tela de boas-vindas até a pessoa tocar em `Continuar no navegador`.
- [ ] **Step 1: Write the failing tests:** mostra `Seu cupom: {CODIGO}`, `Copiar cupom`, botões das duas lojas, a instrução `Baixe o CalorIA e digite o cupom no fim do cadastro para ganhar 15 créditos.` e `Continuar no navegador`, que leva ao fluxo de cadastro mantendo o código pendente; em plataforma nativa a landing nunca aparece.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(referrals): página do cupom no web`.

### Task 5: Admin, notificação e toque no push

**Files:**
- Create: `app/src/features/admin/components/ReferralsTab.tsx`
- Modify: `app/src/features/admin/screens/AdminScreen.tsx` (`TABS`), `app/src/shared/services/admin.service.ts`, `app/src/shared/services/notifications.service.ts` (`NotificationType` com `'referral_reward'`), o parser de toque de push usado no RootNavigator (`ParsedNotificationTap`)
- Test: `app/src/features/admin/components/ReferralsTab.test.tsx`, testes do parser de push

**Interfaces:**
- Consumes: `GET /admin/referrals`, `POST /admin/referrals/:userId/disable|enable` (Plano 1, Task 5).
- [ ] **Step 1: Write the failing tests:**
  - aba `Indicações` aparece em `TABS` só com `useReferralsEnabled()`; lista nome, cupom, `joined`, `rewarded`, `capped` e créditos; `Desativar cupom` e `Reativar cupom` chamam as rotas e atualizam a linha.
  - push com `data: { type: 'referral_reward' }` abre a rota `Referral`.
  - a lista de notificações do app mostra `referral_reward` com o texto que veio do servidor.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** no padrão de `UsersTab.tsx` e do parser de toque existente.
- [ ] **Step 4: Run** `cd app && npx jest && npx tsc --noEmit` — Expected: tudo verde.
- [ ] **Step 5: Commit** `feat(admin): aba de indicações`.
