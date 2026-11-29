# Operação: push de reengajamento

Spec: `docs/superpowers/specs/2026-11-29-push-reengajamento.md`. Plano:
`docs/superpowers/plans/2026-11-29-push-reengajamento.md`.

O backend sai **desligado** (`PUSH_REENGAGEMENT_ENABLED=false`). Ligado, começa em
**dry-run**: grava `push_sends` como faria, sem chamar o Expo.

## Como funciona, em uma linha por peça

- **App:** pede a permissão depois do primeiro registro e manda o token para
  `POST /push/devices` a cada abertura com permissão. Também chama `seen` ao voltar
  para o primeiro plano, `DELETE` no logout e `opened` no toque.
- **Agendador (Vercel Schedules, `vercel.json`):**
  - `push-reengagement-tick` a cada 15 min → `POST /api/internal/push/reengagement/tick`;
  - `push-receipts` de hora em hora → `POST /api/internal/push/receipts`.
  - No plano Hobby o jitter é de até 15 min. O tick cobre isso guardando o fim da
    última janela em `push_tick_state`.
- **Proteção das rotas internas:** `Authorization: Bearer $CRON_SECRET`. Sem a
  variável, a resposta é sempre 401.
- **Entrega:** backend → Expo Push API → APNs (iOS) ou FCM (Android).

## Credenciais (uma vez)

| O quê | Onde fica | Como |
|---|---|---|
| Chave APNs (`.p8`) e capability Push no App ID `br.com.caloriaoficial.app` | EAS | `cd app && eas credentials` → iOS → production → Push Notifications |
| Projeto Firebase com app Android `br.com.caloriaoficial.app` | Firebase | console.firebase.google.com |
| `google-services.json` | EAS, secret de arquivo `GOOGLE_SERVICES_JSON` (nunca no git) | `eas env:create --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --environment production` |
| Chave da conta de serviço FCM v1 (JSON) | EAS | `eas credentials` → Android → production → Google Service Account → FCM V1 |
| `CRON_SECRET` | Vercel, produção, sensível | já criado em 29/11/2026 |
| `EXPO_ACCESS_TOKEN` | Vercel | só se ligar "Enhanced Push Security" no projeto Expo |

O hook `eas-build-pre-install` (`app/scripts/eas-write-env.js`) copia o
`GOOGLE_SERVICES_JSON` para `android/app/google-services.json`. Sem ele, o build
Android sai sem FCM e mostra um aviso no log do EAS.

## Ordem para ligar

1. **Migrations** `034_push_devices.sql` e `035_push_reengagement.sql` no SQL Editor
   (aplicadas em 29/11/2026).
2. **Deploy do backend** com as flags no padrão. Nada é enviado, mas as rotas de
   aparelho passam a existir.
3. **App:**
   - B1 (meta de peso e tela de notificações) pode sair por OTA;
   - B2–B4 mudam o nativo (`expo-notifications`, `aps-environment`,
     `POST_NOTIFICATIONS`, Firebase): **builds de loja** iOS e Android;
   - depois dos builds, atualizar `app/ota-legacy-runtimes.json`.
4. **Dry-run por 7 dias:** `PUSH_REENGAGEMENT_ENABLED=true` com
   `PUSH_REENGAGEMENT_DRY_RUN=true`, e redeploy. Para seguir, as consultas abaixo
   precisam mostrar três coisas:
   - ninguém com mais de 1 push por dia;
   - o primeiro tick sem disparo em massa (veja `enrolled_mid_episode`);
   - nenhum `circuit_breaker`.
5. **Allowlist interna:** `PUSH_REENGAGEMENT_ALLOWLIST=<ids separados por vírgula>`
   e `PUSH_REENGAGEMENT_DRY_RUN=false`. Conferir no aparelho cada passo, o toque
   e o deep link.
6. **Todos:** esvaziar `PUSH_REENGAGEMENT_ALLOWLIST` e fazer o redeploy.

Cada mudança de variável na Vercel só vale depois de um redeploy.

## Flags

| Variável | Padrão | Efeito |
|---|---|---|
| `PUSH_REENGAGEMENT_ENABLED` | `false` | Desligado: o tick responde sem ler nada. |
| `PUSH_REENGAGEMENT_DRY_RUN` | `true` | Grava `status = 'dry_run'` e não chama o Expo. O passo conta como feito (R6). |
| `PUSH_REENGAGEMENT_ALLOWLIST` | vazio | Ids de usuário separados por vírgula. Vazio = todos. |
| `PUSH_TICK_MAX_SENDS` | `500` | Disjuntor (R7): acima disso, o tick não envia nada e grava `circuit_breaker`. |
| `PUSH_TICK_MAX_LOOKBACK` | `30` | Minutos máximos que o tick olha para trás (teto 120: um valor maior falha a validação do env e derruba a API). Depois de queda do agendador, nada mais velho sai (R1). |

## Rollback

Os comandos da Vercel precisam de `$V`, porque a pasta não está vinculada ao projeto:

```bash
V='--project calor-ia-frontend --scope mateusnnogueira451-8950s-projects'
```

- **Parar os envios:** `vercel env rm PUSH_REENGAGEMENT_ENABLED production $V`, depois
  `printf 'false' | vercel env add PUSH_REENGAGEMENT_ENABLED production $V`, e redeploy.
- **Parar o agendador sem deploy:** `vercel schedules disable push-reengagement-tick $V`.
  Para voltar, use `vercel schedules enable push-reengagement-tick $V`. O comando
  `schedules` está em beta na CLI 64.3.1.
- **Reativar** não recupera passos perdidos: o tick só olha os últimos
  `PUSH_TICK_MAX_LOOKBACK` minutos.

## Acompanhamento

```sql
-- Pushes por usuário por dia (precisa ser <= 1). Conta dry_run também.
SELECT user_id, (sent_at AT TIME ZONE 'America/Sao_Paulo')::date AS dia, count(*)
FROM push_sends
WHERE status IN ('sent', 'dry_run') AND sent_at > now() - interval '7 days'
GROUP BY 1, 2 HAVING count(*) > 1;

-- Resultado por passo e status (últimos 7 dias).
SELECT step, status, count(*) FROM push_sends
WHERE created_at > now() - interval '7 days'
GROUP BY 1, 2 ORDER BY 1, 2;

-- Motivos de skipped e failed.
SELECT status, reason, count(*) FROM push_sends
WHERE status IN ('skipped', 'failed') AND created_at > now() - interval '7 days'
GROUP BY 1, 2 ORDER BY 3 DESC;

-- Abertura por passo (só envios reais).
SELECT step, count(*) AS enviados, count(opened_at) AS abertos,
       round(100.0 * count(opened_at) / nullif(count(*), 0), 1) AS pct
FROM push_sends WHERE status = 'sent' GROUP BY 1 ORDER BY 1;

-- Aparelhos ativos e desligados pelo recibo (DeviceNotRegistered).
SELECT platform, count(*) FILTER (WHERE disabled_at IS NULL) AS ativos,
       count(*) FILTER (WHERE disabled_at IS NOT NULL) AS desligados
FROM push_devices GROUP BY 1;

-- Agendador rodando: o fim da última janela deve ter no máximo uns 30 min.
SELECT last_window_end, now() - last_window_end AS atraso FROM push_tick_state;
```

Pelo agendador: `vercel schedules executions list push-reengagement-tick --since 1d $V`.

### Motivos de `skipped` e `failed`

| Motivo | Significa |
|---|---|
| `enrolled_mid_episode` | Entrou no meio de um episódio já parado: os passos anteriores ao ponto de entrada nunca saem (R2). Esperado em massa no primeiro tick. |
| `daily_cap` | Dois passos no mesmo dia ou push recente demais: saiu só um (R3). |
| `recently_open` | O app foi aberto há pouco (R5). |
| `became_active` | O usuário registrou algo entre o cálculo e o envio (R4). |
| `quiet_hours` | Cairia entre 21h e 8h no fuso do aparelho. |
| `circuit_breaker` | Disjuntor do tick (R7). Investigar antes de subir `PUSH_TICK_MAX_SENDS`. |
| `failed` / `in_flight` | O envio foi reservado e a função caiu antes de terminar. Não é reenviado (R1). |
| `failed` / `expo_error`, `expo_ticket_error` | O Expo recusou ou falhou. |

## Teste local

Use um Postgres descartável com bancos cujo nome contenha `push_test`. Rode os
arquivos em sequência, porque cada um recria o schema:

```bash
cd backend
PUSH_TEST_DATABASE_URL=postgres://postgres@localhost:5432/push_test \
  npx vitest run --no-file-parallelism src/modules/push/
```

`push.e2e.integration.test.ts` percorre o caminho inteiro com as fixtures do app:
registro, dry-run, envio real, toque e logout.
