# Operação: cupom de indicação

Spec: `docs/superpowers/specs/2026-12-09-cupom-indicacao.md`.

Cada usuário tem um código de 6 caracteres. Quem se cadastra com o código de outro
(`POST /referrals/redeem`) recebe o bônus de boas-vindas em créditos e quem indicou
ganha 15 créditos, até o teto de 20 indicações recompensadas por mês (mês em horário
de São Paulo). Um bônus de boas-vindas por conta: ou convite de admin, ou cupom.

O backend sai **desligado** (`REFERRALS_ENABLED=false`).

## Rotas (prefixo `/api`)

| Rota | Quem | Para quê |
|---|---|---|
| `GET /referrals/config` | público | `{ enabled, rewardCredits }`; o app usa para decidir se mostra o cupom |
| `GET /referrals/me` | usuário (JWT) | código, link, texto de compartilhar, teto, totais e lista de indicados |
| `POST /referrals/check` | usuário (JWT) | valida um código antes de resgatar (10 req/min) |
| `POST /referrals/redeem` | usuário (JWT) | resgata o código e concede os créditos (10 req/min) |
| `GET /admin/referrals` | admin | lista indicações (`?limit=`) |
| `POST /admin/referrals/:userId/disable` | admin | desativa o código do usuário |
| `POST /admin/referrals/:userId/enable` | admin | reativa o código |

Com a chave desligada, `/me`, `/redeem` e as rotas de admin respondem erro de
"indisponível"; só `/config` segue respondendo (com `enabled:false`).

## Ordem para ligar

1. **Migration** `backend/supabase/migrations/038_referrals.sql` no SQL Editor do
   Supabase. Precisa ser aplicada **depois** de `20261016012212`, `20261021204335`,
   `20261023120000`, `026` e `027` (todas já em produção). Pode rodar de novo sem
   problema (`IF NOT EXISTS`).
2. **Conferir `CREDITS_ENFORCEMENT_ENABLED` em produção.** Desligada, crédito não
   afeta o usuário e o cupom não tem efeito prático.
3. **Vercel, produção:** `REFERRALS_ENABLED=true` (opcional: `REFERRAL_PUBLIC_URL`,
   padrão `https://app.caloriaoficial.com.br/convite`) e refazer o deploy. Ambas já
   constam em `backend/.env.example`.
4. **Teste de fumaça:** `GET /api/referrals/config` deve retornar `enabled:true`.

## Rollback

Tirar `REFERRALS_ENABLED` (ou colocar `false`) na Vercel e refazer o deploy. Os
créditos já concedidos **nunca** são retirados. A migration não precisa ser
desfeita.

## Acompanhamento (SQL Editor)

Indicações por mês:

```sql
SELECT month_key, count(*) AS indicacoes,
       count(*) FILTER (WHERE referrer_rewarded) AS recompensadas
FROM referrals GROUP BY month_key ORDER BY month_key DESC;
```

Quem mais indicou neste mês:

```sql
SELECT r.referrer_id, p.full_name, count(*) AS indicacoes,
       count(*) FILTER (WHERE r.referrer_rewarded) AS recompensadas
FROM referrals r
LEFT JOIN profiles p ON p.id = r.referrer_id
WHERE r.month_key = to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')
GROUP BY r.referrer_id, p.full_name
ORDER BY indicacoes DESC
LIMIT 20;
```

Indicações que bateram no teto (o indicado ganhou, quem indicou não):

```sql
SELECT r.month_key, r.referrer_id, p.full_name, count(*) AS sem_recompensa
FROM referrals r
LEFT JOIN profiles p ON p.id = r.referrer_id
WHERE NOT r.referrer_rewarded AND r.referrer_id IS NOT NULL
GROUP BY r.month_key, r.referrer_id, p.full_name
ORDER BY r.month_key DESC, sem_recompensa DESC;
```

Para frear abuso: `POST /api/admin/referrals/:userId/disable` (ou a aba de admin
do app).

## Riscos conhecidos

- **Farm de contas:** sem confirmação de e-mail e sem identificação de aparelho,
  dá para criar contas e farmar até 20 x 15 créditos por mês. Mitigação: acompanhar
  as consultas acima e desativar o cupom do usuário.
- **Troca mútua:** dois usuários podem usar o código um do outro e cada um fica com
  225 unidades. É permitido, por decisão de produto.
- **Exclusão de conta:** durante a exclusão pode haver um 503 transitório no
  resgate; basta tentar de novo.

## Testes

Unitários e de rota rodam sem banco: `cd backend && npx vitest run --no-file-parallelism`.

Os testes de banco (`referrals.integration.test.ts`, `038_referrals.test.ts`) só rodam
com `TEST_DATABASE_URL` apontando para um Postgres **descartável cujo nome contenha
`credits_test`** (o harness recria os schemas e recusa outros nomes), por exemplo:

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/caloria_credits_test \
  npx vitest run src/modules/referrals/
```

As suítes de banco compartilham o mesmo banco: rode uma por vez ou use
`--no-file-parallelism`. No CI, `.github/workflows/credits-db.yml` roda cada suíte
em passo separado (inclui "Cupom de indicação").
