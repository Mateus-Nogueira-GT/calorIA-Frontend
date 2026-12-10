# Operação: cupom de indicação

Spec: `docs/superpowers/specs/2026-12-09-cupom-indicacao.md`.

Cada usuário tem um código de 6 caracteres. Quem se cadastra com o código de outro
(`POST /referrals/redeem`) recebe um `referral_bonus` de 15 créditos, separado e somado ao bônus de boas-vindas automático, e quem indicou
ganha 15 créditos, até o teto de 20 indicações recompensadas por mês (mês em horário
de São Paulo). Um bônus de boas-vindas por conta: ou convite de admin, ou cupom.

O backend sai **desligado** (`REFERRALS_ENABLED=false`).

## Rotas (prefixo `/api`)

| Rota | Quem | Para quê |
|---|---|---|
| `GET /referrals/config` | público | `{ enabled, rewardCredits }`; o app usa para decidir se mostra o cupom e a tela Indique e ganhe |
| `GET /referrals/me` | usuário (JWT) | código, link, texto de compartilhar, teto, totais e lista de indicados |
| `POST /referrals/check` | usuário (JWT) | valida um código antes de resgatar (10 req/min) |
| `POST /referrals/redeem` | usuário (JWT) | resgata o código e concede os créditos (10 req/min) |
| `GET /admin/referrals` | admin | lista indicações: `?q=` (cupom exato, ou trecho do e-mail/nome), `?limit=` (padrão 100, máx. 200), `?offset=` (0 a 100000); devolve `{ items, hasMore }` |
| `POST /admin/referrals/:userId/disable` | admin | desativa o código do usuário |
| `POST /admin/referrals/:userId/enable` | admin | reativa o código |

Com a chave desligada, `/me`, `/check`, `/redeem` e as rotas de admin respondem 404
(`NOT_FOUND`, "Recurso não encontrado"); só `/config` segue respondendo (com `enabled:false`).

## No app

Tudo some com a chave desligada (`GET /referrals/config` com `enabled:false`).

- **Cadastro:** último passo do ProfileSetup, opcional. Quem chegou pelo link vê o
  cupom já oferecido ("Usar K7MX3P" / "Não usar"); os demais podem digitar. O código
  é conferido (`/check`) antes de salvar o perfil e resgatado (`/redeem`) depois.
  Cupom recusado mostra o motivo e a pessoa segue sem ele. Texto colado (a mensagem
  de compartilhar, o link ou "cupom K7MX3P") vira o código; sem código válido o coach
  pede os 6 caracteres e oferece "Seguir sem cupom", sem chamar o servidor. Depois do
  ProfileSetup não há onde digitar cupom.
- **Cupom do link:** o app guarda o código de `…/convite?c=CODIGO` (web, universal
  link ou `caloria://convite?c=`) só para oferecer no ProfileSetup. Quem já tem conta
  com perfil completo e toca no link não resgata nada: o código é descartado. Logout
  também descarta.
- **Nova tentativa:** o cupom confirmado no cadastro é guardado (só para a mesma
  conta) **antes** do resgate: se o app fechar com a chamada em voo, ou o resgate
  falhar por rede, 5xx, 429 ou 401, o app tenta de novo em silêncio na próxima
  abertura. Sucesso ou recusa (400/409/410/422) encerram. O resgate é idempotente
  (repetir devolve `granted:false`). Se a sessão acabar durante o envio (401 com
  refresh recusado), o app não restaura a sessão: avisa "Sua sessão expirou. Entre de
  novo." (ou "… para terminar o cadastro." se o perfil não chegou a ser salvo) e volta
  ao login. A tentativa **sobrevive ao logout**: ela é de uma conta só e só é
  reenviada quando essa mesma conta entra de novo; o logout apaga só o cupom do link.
- **Indique e ganhe:** tela com o código, compartilhar e a lista de indicados,
  aberta pelo Perfil e pela tela de Créditos. O push "Ana entrou pelo seu cupom"
  abre essa tela só se a chave estiver ligada (push antigo com a chave desligada é
  ignorado); `/referrals/me` com 404 mostra "Indique e ganhe não está disponível agora.".
- **Copiar no celular:** não existe. O app não tem módulo nativo de área de
  transferência (nem `expo-clipboard` nem `@react-native-clipboard/clipboard`) e um
  módulo nativo novo não chega por OTA (`runtimeVersion` por fingerprint). No
  celular o cupom é selecionável e há "Compartilhar". Para ter "Copiar" no nativo é
  preciso um build de loja com um desses módulos.
- **Web:** `/convite?c=CODIGO` sem sessão mostra a página do cupom, com copiar,
  links das lojas e "Continuar no navegador". Enquanto a config não chega, uma tela
  neutra espera até 3 s; ligada a tempo, abre a página do cupom; desligada, com
  falha ou demora, segue o fluxo normal e a página não aparece mais naquela sessão
  (o cupom continua oferecido no cadastro). Na tela Indique e ganhe, a web tem
  "Copiar cupom" e "Copiar link"; sem Web Share (desktop), "Compartilhar" copia a
  mensagem pronta.
- **Admin:** aba "Indicações" no app de admin, com busca ("Buscar por cupom, e-mail
  ou nome": cupom exato, ou trecho do e-mail/nome), "Carregar mais" (páginas de 100)
  e o botão para desativar/reativar o código de um usuário. "Créditos ganhos" já é
  em créditos (15 por indicação com crédito).

**Cache da chave:** o app lê `/referrals/config` uma vez por sessão e guarda o
resultado enquanto está aberto. Desligar a chave só esconde o cupom e a tela depois
que o app é reiniciado; até lá, as rotas passam a responder 404 e a tela Indique e
ganhe mostra "Indique e ganhe não está disponível agora.". Da mesma forma, ligar a chave só aparece para quem já tinha
o app aberto com a chave desligada depois de reiniciar.

## Ordem para ligar

1. **Migration** `backend/supabase/migrations/038_referrals.sql` no SQL Editor do
   Supabase. Precisa ser aplicada **depois** de `20261016012212`, `20261021204335`,
   `20261023120000`, `026` e `027` (todas já em produção). Pode rodar de novo sem
   problema (`IF NOT EXISTS`).

   Antes de aplicar, em horário de pouco movimento:

   - Comece a execução no SQL Editor com `SET lock_timeout = '5s';`.
   - Rode antes as duas consultas de pré-checagem:
     `SELECT DISTINCT kind FROM credit_ledger;` e
     `SELECT DISTINCT type FROM notifications;`. Todo valor retornado precisa estar
     nas listas permitidas da migration (`credit_ledger_kind_check` e
     `notifications.type`); se aparecer algum fora delas, **pare** e não aplique.
2. **Conferir `CREDITS_ENFORCEMENT_ENABLED` em produção.** Desligada, crédito não
   afeta o usuário e o cupom não tem efeito prático.
3. **Vercel, produção:** `REFERRALS_ENABLED=true` (opcional: `REFERRAL_PUBLIC_URL`,
   padrão `https://app.caloriaoficial.com.br/convite`) e refazer o deploy. Ambas já
   constam em `backend/.env.example`.
4. **Teste de fumaça:** `GET /api/referrals/config` deve retornar `enabled:true`.

Atenção: `/credits/wallet` e `/credits/ledger` são governadas pelas chaves de
créditos (`creditsVisible`), não por `REFERRALS_ENABLED`. Ligar só
`REFERRALS_ENABLED` concede créditos que o usuário talvez não consiga ver.

Limite de 10 tentativas por minuto em /check e /redeem: o excesso responde 429 com `error: 'TOO_MANY_REQUESTS'`.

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

Para frear abuso, o admin busca o cupom (ou o e-mail) na aba "Indicações" do app de
admin e desativa o código (ou direto pela API: `POST /api/admin/referrals/:userId/disable`).

## Riscos conhecidos

- **Farm de contas:** sem confirmação de e-mail e sem identificação de aparelho,
  dá para criar contas e farmar até 20 x 15 créditos por mês. Mitigação: acompanhar
  as consultas acima e desativar o cupom do usuário.
- **Troca mútua:** dois usuários podem usar o código um do outro. Cada conta ganha
  +75 unidades de `referral_bonus` (15 créditos) por usar o código, além das 75 do
  bônus de boas-vindas automático. O `referral_reward` de +75 de quem indicou só
  acontece enquanto ele está abaixo do teto mensal (`referrer_rewarded`); dentro do
  teto, cada conta chega a 75 + 75 + 75 = 225 unidades. Passado o teto, quem indicou
  não ganha o +75. É permitido, por decisão de produto.
- **Exclusão de conta:** se uma conta for excluída no exato momento de um resgate,
  o resgate pode falhar com erro temporário (503) - basta tentar de novo.

## Testes

Sem banco: `cd backend && npx vitest run --no-file-parallelism`. Isso inclui
`backend/supabase/migrations/038_referrals.test.ts`, que só confere o texto do SQL.

A suíte de banco é `src/modules/referrals/` (`referrals.integration.test.ts`) mais
`src/modules/admin/admin.integration.test.ts`. Ela só roda com `TEST_DATABASE_URL` apontando para um Postgres **descartável cujo nome contenha
`credits_test`** (o harness recria os schemas e recusa outros nomes), por exemplo:

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/caloria_credits_test \
  npx vitest run src/modules/referrals/
```

As suítes de banco compartilham o mesmo banco: rode uma por vez ou use
`--no-file-parallelism`. No CI, `.github/workflows/credits-db.yml` roda cada suíte
em passo separado (inclui "Cupom de indicação").
