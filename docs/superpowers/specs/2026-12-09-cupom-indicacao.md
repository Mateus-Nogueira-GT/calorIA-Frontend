# Cupom de indicação

**Status:** spec aprovada no grilling de 09/12/2026, nada implementado.
**Planos:** `docs/superpowers/plans/2026-12-09-cupom-indicacao-1-backend.md` e `…-2-app.md`.

## Objetivo

Todo usuário com conta tem um cupom. Quem cria conta com ele e termina o cadastro inicial ganha 15 créditos, e quem indicou ganha 15 créditos, até 20 indicações recompensadas por mês.

## Decisões do grilling

| # | Decisão |
|---|---|
| Q1 | O crédito cai quando a pessoa indicada termina o cadastro inicial (ProfileSetup). |
| Q2 | Os dois ganham 15 créditos (75 unidades; 1 crédito = 5 unidades; foto = 15 unidades). |
| Q3 | Teto de 20 indicações recompensadas por mês para quem indica. |
| Q4 | Só conta conta nova; ninguém indica a si mesmo; cada conta é indicada uma vez. |
| Q5/Q8 | Código curto por usuário, mais um link que já preenche o código. |
| Q6 | Todo usuário com conta tem cupom. |
| Q7 | Tela "Indique e ganhe" no perfil e na tela de créditos. |
| Q9 | Código gerado automaticamente: 6 caracteres de `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (sem 0, O, 1, I), fixo, sem edição. |
| Q10 | O cupom entra no ProfileSetup, opcional, já preenchido quando veio pelo link. Depois do ProfileSetup não há onde digitar. |
| Q11 | Um bônus extra por conta: cupom de indicação ou convite de admin, o que vier primeiro. |
| Q12 | O teto zera no mês do calendário em `America/Sao_Paulo`. Passado o teto, quem indicou não ganha; a pessoa indicada ganha mesmo assim. |
| Q13 | Push para quem indicou quando ganha: "Ana entrou pelo seu cupom: +15 créditos". Na tela, só o primeiro nome de cada indicado. |
| Q14 | Chave `REFERRALS_ENABLED`, desligada por padrão. Desligada, o campo e a tela não aparecem e as rotas respondem 404. |
| Q15 | Sem o app instalado, o link abre a página web `/convite` com o cupom, botão de copiar e links das lojas. Sem deferred deep link. |
| Q16 | Cupom inválido mostra o motivo no ProfileSetup e a pessoa segue sem ele. |
| Q17 | Texto de compartilhar: `Tô usando o CalorIA pra contar calorias por foto. Usa meu cupom {CODIGO} e ganha 15 créditos: {LINK}`. Na interface o nome é "cupom". |
| Q18 | Admin vê as indicações por usuário e desativa (e reativa) o cupom de alguém. Crédito concedido nunca é retirado. |
| Q19 | Usuários existentes ganham o cupom na primeira vez que abrem "Indique e ganhe". |

## Regras técnicas (decididas na escrita da spec)

- **"Conta nova"** no servidor: `auth.users.created_at` há no máximo 7 dias. É a defesa do servidor; a regra de produto ("só antes de concluir o ProfileSetup") é garantida pelo app, que só oferece o campo nessa tela.
- **"Terminou o cadastro"** no servidor: o perfil tem `height_cm`, `weight_kg` e `goal` preenchidos. O app chama o resgate logo depois do `PUT /users/me/profile` do ProfileSetup dar certo.
- **Um bônus por conta:** `credit_welcome_claims` (chave `user_id`) passa a aceitar ou `invite_id` ou `referral_id`, exatamente um. O convite de admin e o cupom disputam a mesma linha.
- **Extrato:** dois `kind` novos em `credit_ledger`, `referral_bonus` (pessoa indicada) e `referral_reward` (quem indicou), ambos com `units = 75` e ligados a `referral_id`, únicos por `(referral_id, kind)`.
- **Teto:** conta-se `referrals` com `referrer_rewarded = true` no mesmo `month_key` (`YYYY-MM` em São Paulo). A contagem acontece com o cupom de quem indicou travado (`FOR UPDATE`), para dois resgates simultâneos não passarem de 20.
- **Link:** `{REFERRAL_PUBLIC_URL}?c={CODIGO}`, com `REFERRAL_PUBLIC_URL` padrão `https://app.caloriaoficial.com.br/convite`. A rota `/convite` já é Universal Link (iOS) e App Link (Android); o convite de admin usa o fragmento `#token` e o cupom usa a query `?c=`, então os dois convivem.
- **Entrada do código:** maiúsculas, sem espaços nem hífens (`k7m x3p` vira `K7MX3P`).
- **Push:** depois do commit e sem bloquear a resposta, grava uma notificação no app (`createNotification`) e envia push aos aparelhos ativos de quem indicou. Falha de push não desfaz nada.

## Erros do resgate e da validação

| Código | HTTP | Mensagem |
|---|---|---|
| `REFERRAL_CODE_UNAVAILABLE` | 410 | Cupom inválido ou desativado. |
| `REFERRAL_SELF` | 422 | Este cupom é seu: ele serve para indicar outras pessoas. |
| `REFERRAL_ACCOUNT_NOT_NEW` | 409 | O cupom vale só para contas novas. |
| `WELCOME_ALREADY_CLAIMED` | 409 | Você já recebeu um bônus de boas-vindas. |
| `REFERRAL_PROFILE_INCOMPLETE` | 409 | Termine o cadastro para usar o cupom. (só no resgate) |

## Fora do escopo

Deferred deep link, código personalizado, recompensa em dinheiro, retirada de crédito, detecção de aparelho.

## Riscos conhecidos

- Sem confirmação de e-mail e sem identificação de aparelho, alguém pode criar contas para farmar até 20 × 15 créditos por mês. O admin vê e desativa o cupom.
- Com `CREDITS_ENFORCEMENT_ENABLED=false`, crédito ainda não faz diferença para o usuário. Conferir em produção antes de ligar `REFERRALS_ENABLED`.

## Verificação e aceite

- Backend: vitest (unitários e integração com banco) cobrindo cada linha da tabela de erros, o teto de 20 com resgates simultâneos, a virada de mês em São Paulo e a convivência com o convite de admin.
- App: jest cobrindo captura do link, passo do cupom no ProfileSetup, tela "Indique e ganhe" e aba de admin.
- Migração `038_referrals.sql` aplicada à mão no SQL Editor antes de ligar a chave.
