# Push de reengajamento: plano em duas frentes paralelas

> **Para agentes:** use a sub-skill superpowers:subagent-driven-development e vá tarefa por tarefa, marcando os checkboxes. As frentes **A (backend)** e **B (app)** rodam em paralelo, cada uma no seu worktree e na sua branch. As duas só dependem da Tarefa 0.

**Spec:** [2026-11-29-push-reengajamento.md](../specs/2026-11-29-push-reengajamento.md), revisão 2.

**Objetivo:** montar a infraestrutura de push e o motor de reengajamento da cadência 1/2/3/5/7/14/30, com as regras contra flood R1–R8. O envio sai em dry-run e atrás de flag.

## Como as frentes se encaixam

```
Tarefa 0 (contrato + fixtures) ──┬──► Frente A: backend   (fix/push-backend, ../calorIA-push-backend)
                                 └──► Frente B: app       (fix/push-app,     ../calorIA-push-app)
                                            │
                     Integração I (merge das duas + teste de ponta a ponta)
                                            │
                     Fase D: credenciais, builds de loja, dry-run, rollout (com o usuário)
```

- **O que cada frente toca:**
  - a Frente A mexe só em `backend/` e em `vercel.json`;
  - a Frente B mexe só em `app/`.
- **Contrato:** é o único arquivo compartilhado, `docs/superpowers/specs/fixtures/push-contract/*.json`, e fica congelado depois da Tarefa 0. Se uma frente precisar mudar o contrato, ela para, abre a mudança nesta spec e avisa a outra frente.
- **Desenvolvimento do app sem o backend:** a Frente B trabalha contra mocks montados a partir dos fixtures, então não depende do backend estar pronto.

## Restrições globais

- **TDD em toda tarefa:** primeiro o teste que falha, depois a correção.
- **Migrations:** começam em `034_*`. Não editar migrations antigas.
- **Postgres nos testes:** só local e descartável.
- **Serviços externos:** nenhuma chamada real ao Expo, à Apple ou ao Google nos testes.
- **Flags com padrão seguro:**
  - `PUSH_REENGAGEMENT_ENABLED=false`;
  - `PUSH_REENGAGEMENT_DRY_RUN=true`;
  - sem essas flags configuradas, produção se comporta igual a hoje.
- **Git:** staging só com caminhos explícitos, um commit por tarefa e nada de push sem pedido.

---

## Tarefa 0: contrato e fixtures (antes das frentes)

- [ ] Criar `docs/superpowers/specs/fixtures/push-contract/` com os JSONs abaixo:
  - `device-register.request.json`, que é válido;
  - `device-register.invalid-token.json`, que deve dar 422;
  - `device-seen.request.json`;
  - `opened.request.json`;
  - `profile.patch.json`, com `target_weight_kg`, `push_reminders_enabled` e `push_show_numbers`;
  - `profile.response.json`;
  - `notification-payloads.json`, com um payload por passo (1, 2, 3, 5, 7, 14 e 30) mais um `kind` e um `deep_link` desconhecidos.
- [ ] Commit `docs(push): contrato e fixtures`.
- [ ] Criar as duas branches e os dois worktrees a partir desse commit.

---

## Frente A: backend (`fix/push-backend`)

### A1. Migrations 034 e 035 e a função `user_last_registro`
- [ ] Criar o harness `backend/src/modules/push/push.integration.test.ts`:
  - variável `PUSH_TEST_DATABASE_URL`, com guarda `push_test`;
  - aplica 001, 003, 006, 011, 022, 033 e as novas migrations.
- [ ] Testes que falham:
  - cascata de `push_devices`, `push_enrollments` e `push_sends` na exclusão da conta, rodando como `supabase_auth_admin` (lição da 033);
  - os `UNIQUE`s;
  - os CHECKs;
  - `user_last_registro` com dados em `meals`, em `diet_meals` e em `weight_entries`, e com fusos diferentes.
- [ ] Escrever as migrations: idempotentes e com RLS fechada. Qualquer trigger nova precisa ser `SECURITY DEFINER`, com `search_path` fixo.
- [ ] Commit.

### A2. Rotas de aparelho, abertura e perfil
- [ ] Testes de contrato que leem os fixtures da Tarefa 0:
  - `POST /push/devices` faz upsert e reatribui o token para outra conta;
  - token malformado devolve 422 `INVALID_PUSH_TOKEN`;
  - `seen` atualiza `last_seen_at` e `timezone`;
  - `DELETE` é idempotente e só afeta o próprio usuário;
  - `opened` só aceita um `send_id` do próprio usuário;
  - `PATCH` e `GET /users/me` com os campos novos;
  - sem bearer, a resposta é 401.
- [ ] Implementar `push.routes.ts`, `push.service.ts` e `push.schemas.ts`, e os campos novos em `users`.
- [ ] Commit.

### A3. Motor puro `nextReengagementStep`
- [ ] Tabela de testes da cadência:
  - cada linha da spec §2, com as condições de §3;
  - variações de fuso;
  - janela de 15 minutos;
  - silêncio noturno;
  - domingo do dia 7;
  - meta atingida;
  - `show_numbers` desligado.
- [ ] Tabela de testes **anti-flood**, um caso por regra:
  - **R1:** um tick fora da janela devolve nada. Um passo de ontem não enviado não sai hoje.
  - **R2:** ponto de entrada no dia 10 → os dias 1–7 viram `enrolled_mid_episode` e nada sai antes do dia 14. Ponto de entrada no dia 3 antes das 19h → o dia 3 **não** sai, porque é igual ao dia de entrada; o próximo passo é o dia 5.
  - **R3:** dois passos no mesmo dia → sai só o mais tardio e o outro vira `daily_cap`. Um push há 10 h → nenhum envio, por causa das 18 h mínimas.
  - **R5:** `last_seen_at` há 3 h → `recently_open`, e o passo não é remarcado.
  - **R6:** passo com `dry_run` → não sai como real.
- [ ] Implementar. As constantes (4/7, 21h–8h, 15 min, 18 h, 12 h) ficam num único objeto.
- [ ] Commit.

### A4. Tick, disjuntor, revalidação e envio
- [ ] Testes de integração com Postgres e um client Expo falso:
  - **Lançamento:** uma base com usuários espalhados entre os dias 1 e 40. No primeiro tick com o envio ligado, nenhum usuário recebe mais de 1 push. Todos os parados há mais de 1 dia só recebem passos futuros (R2). Um segundo tick na mesma janela não envia nada.
  - **Retomada:** com o agendador "parado" por 2 dias e religado, nenhum passo perdido é enviado (R1).
  - **R4:** um registro feito entre o cálculo e o envio resulta em `became_active`, sem envio.
  - **R7:** com `PUSH_TICK_MAX_SENDS=2` e 3 elegíveis, zero envios e três `circuit_breaker`.
  - **R6:** dry-run seguido de envio real não reenvia os passos do episódio.
  - **Concorrência:** dois ticks concorrentes não duplicam envios.
  - **Flags:** com a flag desligada, nada acontece. A allowlist restringe quem recebe.
  - **Falha do client:** uma falha vira `failed` sem derrubar o lote.
  - **Jitter:** o envio é espalhado em até 5 min. Testar com um relógio controlado.
- [ ] Implementar o `reengagement.service.ts`, o `push.client.ts` (Expo Push API, timeout e lotes de 100) e o endpoint `/internal/push/reengagement/tick`, protegido por `CRON_SECRET`.
- [ ] Variáveis de ambiente novas, documentadas em `.env.example`:
  - `PUSH_REENGAGEMENT_ENABLED`;
  - `PUSH_REENGAGEMENT_DRY_RUN`;
  - `PUSH_REENGAGEMENT_ALLOWLIST`;
  - `PUSH_TICK_MAX_SENDS`;
  - `CRON_SECRET`;
  - `EXPO_ACCESS_TOKEN`, opcional.
- [ ] Commit.

### A5. Recibos e agendamento
- [ ] Testes:
  - `DeviceNotRegistered` preenche `disabled_at` e os outros erros são ignorados;
  - o endpoint de recibos é protegido.
- [ ] Configurar `schedules` em `vercel.json`: o tick a cada 15 min e os recibos a cada hora, só em produção. Conferir a sintaxe com a skill `vercel:vercel-schedules`.
- [ ] Commit.
- [ ] Rodar typecheck, a suíte completa e todas as integrações.

---

## Frente B: app (`fix/push-app`)

### B1. Perfil: meta de peso e tela de notificações (sai por OTA)
- [ ] Testes, com o mock do `profile.*.json`:
  - o campo "Meta de peso" aceita vírgula decimal, valida o intervalo de 20 a 400 e salva;
  - Perfil › Notificações tem os dois toggles e salva.
  - Sem o módulo nativo de notificações, a tela mostra "Disponível na próxima versão do app" no lugar do status da permissão. Essa detecção acontece em tempo de execução, não em tempo de build.
- [ ] Implementar e fazer o commit. Esta tarefa pode ser mergeada e publicada por OTA antes do resto.

### B2. Base nativa
- [ ] Rodar `npx expo install expo-notifications`.
- [ ] iOS: incluir `aps-environment`.
- [ ] Android: incluir `POST_NOTIFICATIONS`, criar o canal `lembretes` e referenciar o `google-services.json` como secret de arquivo do EAS, sem commitar o arquivo.
- [ ] Gerar o fingerprint novo e registrar no commit que ele mudou. Commit.

### B3. Permissão, token, fuso e `seen`
- [ ] Testes do `push.service.ts`, com os mocks dos fixtures de device:
  - a folha própria aparece depois do primeiro registro salvo, e depois mais no máximo 2 vezes, a cada 14 dias;
  - "Sim" abre a permissão do sistema;
  - com permissão, o app faz `POST /push/devices` com o fuso IANA;
  - ao voltar para o primeiro plano, chama `POST /push/devices/seen`;
  - no logout, chama `DELETE`;
  - na troca de conta, usa a guarda de sessão (`captureSessionOwner`) e não registra o token da conta anterior.
- [ ] Implementar e fazer o commit.

### B4. Toque na notificação
- [ ] Testes, para cada payload de `notification-payloads.json`:
  - com o app aberto, navega para a rota certa;
  - com o app fechado, espera a navegação montar e navega;
  - chama `POST /push/opened` com o `send_id`;
  - ignora `kind` e `deep_link` desconhecidos.
- [ ] Implementar e fazer o commit.
- [ ] Rodar `tsc` e o jest completo.

---

## Integração I (depois das duas frentes)

- [ ] Fazer o merge de `fix/push-backend` e `fix/push-app` numa branch de integração.
- [ ] Rodar as suítes completas e as integrações.
- [ ] Teste de ponta a ponta local:
  - backend contra o Postgres local e o app web, ou o simulador com token falso;
  - registrar um aparelho, simular um usuário parado e rodar o tick em dry-run;
  - conferir o `push_sends` e o payload gerado contra os fixtures.
- [ ] Atualizar o runbook `docs/operacao-push.md` com as credenciais, as flags, o rollback (`PUSH_REENGAGEMENT_ENABLED=false`) e as consultas de acompanhamento:
  - pushes por usuário por dia (precisa ser ≤ 1);
  - motivos de `skipped`;
  - abertura por passo.

## Fase D: rollout (com o usuário)

- [ ] **Credenciais, feitas pelo usuário:**
  - capability Push no App ID e chave APNs no EAS;
  - Firebase com FCM, chave FCM v1 no EAS e `google-services.json` como secret de arquivo.
- [ ] Aplicar as migrations 034 e 035 no Supabase.
- [ ] Fazer deploy do backend com as flags no padrão, isto é, desligado.
- [ ] OTA da B1. Builds de loja do iOS e do Android com B2 a B4. Atualizar `ota-legacy-runtimes.json`.
- [ ] Ligar o dry-run (`ENABLED=true` com `DRY_RUN=true`) e acompanhar por 7 dias. Critérios para seguir:
  - nenhum usuário com mais de 1 push por dia;
  - o primeiro tick não teria disparado em massa;
  - o disjuntor não foi acionado.
- [ ] Envio real só para a allowlist interna, conferindo no aparelho cada passo, o toque e o deep link.
- [ ] Abrir para todos e medir.
