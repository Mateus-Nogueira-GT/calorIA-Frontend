# Push de reengajamento: plano de implementação

> **Para agentes:** use a sub-skill superpowers:subagent-driven-development (ou superpowers:executing-plans) e siga tarefa por tarefa. Os checkboxes marcam o andamento.

**Spec:** [2026-11-29-push-reengajamento.md](../specs/2026-11-29-push-reengajamento.md)
**Objetivo:** criar a infraestrutura de push (token por aparelho e envio pelo Expo) e o motor de reengajamento por dias parados, seguindo a cadência 1/2/3/5/7/14/30 da spec. O envio sai em dry-run, atrás de flag.
**Stack:**
- **Backend:** Fastify, Zod, postgres.js, Vitest e Expo Push API (`fetch`; o `expo-server-sdk` é opcional).
- **App:** React Native/Expo 56, `expo-notifications` e Jest.
- **Agendamento:** Vercel Schedules.

## Restrições globais

- **TDD em toda tarefa:** primeiro o teste que falha, depois a correção.
- **Banco:**
  - migrations novas só a partir da `034_*`, sem editar as antigas;
  - testes de Postgres só em banco local descartável.
- **Produção:** nenhuma chamada real ao Expo, à Apple ou ao Google nos testes. O envio é injetado, com um client fake.
- **Flags:** `PUSH_REENGAGEMENT_ENABLED=false` e `PUSH_REENGAGEMENT_DRY_RUN=true` por padrão. Sem elas configuradas, o comportamento em produção é idêntico ao de hoje.
- **Nativo e OTA:**
  - a parte de app que depende de `expo-notifications` muda o fingerprint e só chega por build de loja;
  - o resto do app (Perfil, meta de peso) pode sair por OTA antes.
- **Git:** staging só com caminhos explícitos e um commit por tarefa.

## Fase A: Backend (pode ir para produção sem o app novo)

### Task A1: migrations 034 e 035
- **Arquivos:** `backend/supabase/migrations/034_push_devices.sql` e `035_push_reengagement.sql`.
- **Teste:** criar `backend/src/modules/push/push.integration.test.ts`, com o harness `PUSH_TEST_DATABASE_URL` e guarda `push_test`. Ele aplica as migrations base (001, 003, 006, 011, 022) e as novas.
- [ ] Testes que falham:
  - exclusão do usuário em cascata, cobrindo `push_devices` e `push_sends`;
  - `UNIQUE(expo_token)`;
  - `UNIQUE(user_id, episode_date, step)`;
  - CHECK de `target_weight_kg`.
- [ ] Escrever as migrations: idempotentes, com RLS ligada e sem policies (só o backend acessa).
- [ ] Criar a função `user_last_registro(uuid)`, que devolve uma `date` com o maior valor entre:
  - `meals.meal_date`;
  - a data local de `diet_meals.completed_at`;
  - a data local de `weight_entries.created_at`.

  Ela recebe o fuso como parâmetro. Testar com dados nos três lugares.
- [ ] Commit `feat(push): tabelas de aparelhos e envios de reengajamento`.

### Task A2: rotas de aparelho
- **Arquivos:** `backend/src/modules/push/push.routes.ts`, `push.service.ts`, `push.schemas.ts` e o registro em `server.ts`.
- [ ] Testes de rota:
  - `POST /push/devices` faz upsert e reatribui um token que estava com outro usuário;
  - token inválido (não `ExponentPushToken[...]`) recebe 422;
  - `DELETE` só remove o token do próprio usuário;
  - `POST /push/opened` grava `opened_at` só em envio do próprio usuário;
  - sem bearer, 401.
- [ ] Implementar, com rate limit por conta (já existe).
- [ ] Commit.

### Task A3: motor de elegibilidade (função pura)
- **Arquivos:** `backend/src/modules/push/reengagement.ts` e `reengagement.test.ts`.
- **Interface:** `nextReengagementStep(state: ReengagementState, nowUtc: Date): { step, title, body, deepLink } | { skip: reason }`.
- [ ] Tabela de testes cobrindo cada linha da cadência e cada condição:
  - dia 1 com almoço do plano às 12:15, sem plano (12h30) e para quem não registra com frequência (skip);
  - dia 2 com sequência 6 e com sequência 2 (skip);
  - dia 3 com plano (próxima refeição, preferindo o jantar, e horário antes das 8h ignorado) e sem plano (skip);
  - dia 5 com meta, sem meta (skip), meta atingida, objetivo incoerente (skip) e `show_numbers` desligado;
  - dia 7 num domingo, dia 7 numa quarta (espera o domingo) e domingo depois do dia 13 (pula);
  - dias 14 e 30; dia 31 ou mais, silêncio;
  - passo já enviado no episódio (skip);
  - dois passos no mesmo dia (sai só o mais tardio);
  - silêncio noturno;
  - janela de 15 min (fora dela, skip);
  - fusos `America/Sao_Paulo`, `America/Manaus` e `Europe/Lisbon`;
  - preferência desligada;
  - conta sem nenhum registro.
- [ ] Implementar com os modelos de texto e as variações da spec §5. As constantes (4 de 7, 21h–8h, janela) ficam num único objeto.
- [ ] Commit.

### Task A4: montagem do estado e tick do agendador
- **Arquivos:** `backend/src/modules/push/reengagement.service.ts` e `push.client.ts` (Expo Push API, com timeout e lotes de 100).
- **Endpoint:** `POST /internal/push/reengagement/tick` com `Authorization: Bearer ${CRON_SECRET}`.
- [ ] Testes de integração (Postgres):
  - um tick com usuários em cada dia parado gera exatamente os `push_sends` esperados;
  - dois ticks concorrentes não duplicam (`UNIQUE`);
  - em dry-run, grava `status='dry_run'` e não chama o client;
  - com flag desligada, não faz nada;
  - a allowlist restringe;
  - um novo registro encerra o episódio e o próximo tick não envia;
  - uma falha do client grava `failed` sem derrubar o lote.
- [ ] Implementar a consulta em lote: usuários com token ativo, preferência ligada e último registro entre 1 e 30 dias, paginada.
- [ ] Adicionar `env`: `PUSH_REENGAGEMENT_ENABLED`, `PUSH_REENGAGEMENT_DRY_RUN`, `PUSH_REENGAGEMENT_ALLOWLIST`, `CRON_SECRET` e `EXPO_ACCESS_TOKEN` (opcional), tudo em `.env.example`.
- [ ] Commit.

### Task A5: recibos e agendamento
- [ ] Teste: o job de recibos marca `disabled_at` em `DeviceNotRegistered` e ignora os outros erros.
- [ ] Endpoint `POST /internal/push/receipts`, também protegido.
- [ ] Em `vercel.json`, usar `schedules`: o tick a cada 15 min e os recibos a cada hora, só em produção. Conferir a sintaxe com a skill `vercel:vercel-schedules` antes de escrever.
- [ ] Commit.

### Task A6: perfil (meta de peso e preferências)
- [ ] Testes:
  - `PATCH /users/me` aceita `target_weight_kg` (20–400, ou null), `push_reminders_enabled` e `push_show_numbers`;
  - `GET /users/me` devolve esses campos;
  - o schema continua recusando `is_admin`.
- [ ] Implementar. Commit.

## Fase B: App sem nativo (sai por OTA)

### Task B1: meta de peso e tela de notificações no Perfil
- [ ] Testes:
  - o campo "Meta de peso" no editar perfil valida (vírgula decimal) e salva;
  - a tela Perfil › Notificações mostra e salva os dois toggles.
  - Enquanto `expo-notifications` não existir no build, a tela mostra "Disponível na próxima versão do app" no lugar do status de permissão.
- [ ] Implementar. Commit.

## Fase C: App com push (build de loja)

### Task C1: dependência e configuração nativa
- [ ] `npx expo install expo-notifications`.
- [ ] iOS: incluir `aps-environment` no `calorIA.entitlements`.
- [ ] Android: incluir `POST_NOTIFICATIONS` no manifest, configurar o canal `lembretes` e referenciar o `google-services.json` no build EAS como secret de arquivo, sem commit.
- [ ] Gerar o fingerprint, registrar o valor novo e confirmar que o app sobe nos testes. Commit.

### Task C2: permissão, token e fuso
- **Arquivo:** `app/src/shared/services/push.service.ts` e testes.
- [ ] Testes:
  - a folha própria aparece depois do primeiro registro salvo (uma vez, mais no máximo duas reapresentações a cada 14 dias);
  - o "Sim" chama a permissão do sistema;
  - com permissão, obtém o token e faz `POST /push/devices` com o fuso IANA;
  - voltar ao primeiro plano com fuso ou token diferente reenvia;
  - o logout chama `DELETE`;
  - a troca de conta usa a guarda de sessão (`captureSessionOwner`).
- [ ] Implementar. Commit.

### Task C3: toque na notificação
- [ ] Testes:
  - um payload `{ kind:'reengagement', step, deep_link }` navega para a rota certa, com o app aberto e com o app fechado (espera a navegação montar);
  - chama `POST /push/opened`;
  - um payload desconhecido é ignorado.
- [ ] Implementar. Commit.

## Fase D: Credenciais, build e rollout (com o usuário)

- [ ] **Usuário:**
  - ativar Push Notifications no App ID;
  - gerar a chave APNs no EAS;
  - criar o projeto Firebase com FCM;
  - enviar a chave FCM v1 ao EAS;
  - subir o `google-services.json` como secret de arquivo do EAS.
- [ ] Aplicar as migrations 034 e 035 no Supabase.
- [ ] Deploy do backend com as flags padrão, ou seja, desligado.
- [ ] Builds de loja (iOS e Android) e envio para revisão. Atualizar `ota-legacy-runtimes.json`.
- [ ] Com o build publicado:
  - ligar `PUSH_REENGAGEMENT_ENABLED=true` mantendo `DRY_RUN=true`;
  - ler `push_sends` por 7 dias (volume por passo, horários e textos).
- [ ] Ligar o envio real só para a allowlist interna e conferir no aparelho de cada passo, incluindo o toque e o deep link.
- [ ] Abrir para todos. Acompanhar abertura e retorno em 48 h por passo.

## Fechamento

- [ ] Rodar typecheck, as suítes completas, a integração de push e lint nos arquivos tocados.
- [ ] Atualizar `docs/qa/pente-fino-deploy.md` (ou um runbook novo, `docs/operacao-push.md`) com as credenciais, as flags, o rollback (`PUSH_REENGAGEMENT_ENABLED=false`) e as consultas de acompanhamento.
