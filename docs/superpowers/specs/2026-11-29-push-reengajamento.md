# Push de reengajamento por dias parados

Data: 29/11/2026. Base: `origin/main` `f4a000d`.
Plano: [2026-11-29-push-reengajamento.md](../plans/2026-11-29-push-reengajamento.md).
Status: **proposta**.

## 1. Objetivo

Trazer de volta quem parou de registrar, com uma sequência curta de pushes que se apoia na rotina da própria pessoa: o horário do almoço do plano, a refeição de hoje, a meta de peso e o coach. A cadência segue a tabela do produto. Depois do dia 30 o app fica em silêncio até a pessoa voltar.

Hoje o CalorIA não tem push nenhum. Esta spec cobre:
- a infraestrutura de push (token por aparelho, envio, credenciais);
- o motor de reengajamento.

Os pushes sociais (curtida, comentário, amizade) usam a mesma infraestrutura, mas ficam numa spec própria.

## 2. A cadência (adotada como está)

| Dia parado | Quando (no fuso do usuário) | Mensagem (exemplo, adaptada aos dados) | Condição | Abre |
|---|---|---|---|---|
| 1 | No horário do almoço do plano; sem plano, 12h30 | "Já almoçou? Uma foto do prato e o CalorIA calcula tudo." | Só quem registra com frequência (§3.3) | Scanner |
| 2 | 19h | Sequência que acabou de quebrar (§3.4) | Só se a sequência era ≥ 3 | Scanner |
| 3 | No horário de uma refeição do plano de hoje | "Seu jantar de hoje no plano: frango com legumes, 520 kcal." | Só quem tem plano ativo | Dieta (dia de hoje) |
| 5 | 18h | "Faltam 3,2 kg para sua meta. Quer ver sua evolução?" | Só quem tem meta e peso registrado | Evolução |
| 7 | No primeiro domingo, às 10h, a partir do dia 7 | "Uma semana sem registros. Recomeçar leva 10 segundos: tire uma foto da próxima refeição." | Todos | Scanner |
| 14 | 12h | "O coach está aqui se quiser ajustar seu plano. Ele refaz de acordo com sua rotina atual." | Todos | Coach |
| 30 | 12h | "Sua conta e seu histórico continuam aqui quando quiser voltar." | Todos. É o último push; depois, silêncio | Dashboard |

Os textos finais saem de modelos com variáveis (§5) e passam por revisão do produto antes de ligar.

## 3. Definições

### 3.1 Registro

Contam como registro as ações do usuário que alimentam o diário:
- uma refeição salva no diário (`meals`, pelo scanner, manual ou pelo cartão do coach);
- uma refeição do plano marcada como feita (`diet_meals.completed_at`);
- um peso registrado (`weight_entries`).

Abrir o app, conversar com o coach ou só analisar uma foto sem salvar **não** conta. A tabela fala em "registros".

### 3.2 Dia parado

**Último registro** é a maior data local entre os registros. Para refeição usa-se `meal_date`; para refeição do plano e peso, a data local de `completed_at` e `created_at`.

**Dia parado N** é o dia local em que `hoje − último registro = N` dias. Exemplo: o último registro foi na segunda, então terça é o dia 1, quarta é o dia 2, e assim por diante.

**Episódio** é o período de inatividade identificado pelo último registro. Cada passo da cadência sai no máximo uma vez por episódio. Qualquer registro encerra o episódio. Se a pessoa parar de novo, a cadência recomeça do dia 1.

### 3.3 "Registra com frequência" (dia 1)

Teve registro em pelo menos 4 dos 7 dias anteriores ao último registro, contando ele. Isso fica numa constante, para ser ajustado com dados.

Para quem não passa nesse filtro, o dia 1 não sai, e a cadência segue normalmente a partir do dia 2.

### 3.4 Sequência (dia 2)

A sequência que já existe (`streaks`) só avança quando a pessoa marca uma refeição do plano. Pela definição do §3.2, no dia 2 ela **já quebrou**: o dia 1 inteiro passou sem registro. Por isso a mensagem do exemplo ("acaba hoje à meia-noite") ficaria falsa.

Mantemos o intervalo e ajustamos o texto para a verdade:
- Exemplo: *"Sua sequência de 6 dias parou ontem. Um registro hoje começa a próxima."*
- Condição: o valor gravado de `current_streak` era ≥ 3 e `last_active_date` é o próprio último registro do episódio. O valor gravado continua lá, porque só a leitura efetiva o zera.

Isso fica registrado como decisão em §9. Se o produto preferir o aviso de "sequência em risco", ele precisa sair às 19h do **dia 1**.

### 3.5 Fuso e horários

**Fuso.** O fuso do usuário vem do aparelho: o app manda o IANA (`Intl.DateTimeFormat().resolvedOptions().timeZone`) ao registrar o token e ao voltar para o primeiro plano. Sem fuso, usa-se `America/Sao_Paulo`.

**Janela de envio.** O agendador roda a cada 15 minutos. Um passo é devido quando o horário local alvo cai na janela `[agora − 15 min, agora)`. Passo perdido, por exemplo por agendador fora do ar, **não** é reenviado depois: só dentro do próprio dia, se ainda houver janela.

**Horário do plano.** Vem do `time_suggestion` da refeição no dia de hoje do plano ativo, em `HH:MM`.
- Dia 1: almoço (`lunch`). Sem plano ou sem horário, 12h30.
- Dia 3: a próxima refeição do dia que ainda está à frente quando o agendador roda, com preferência para o jantar. Se o horário for antes das 8h, ele é ignorado e a próxima refeição é usada.

**Silêncio noturno.** Nada é enviado entre 21h e 8h no horário local, mesmo que o plano diga o contrário.

### 3.6 Meta de peso (dia 5)

Hoje o perfil não tem peso-meta.
- Entra o campo opcional `profiles.target_weight_kg`, editável no Perfil.
- O coach pode preencher esse campo quando a pessoa disser a meta. Isso fica fora do escopo, para uma spec futura.

**Condição do dia 5:**
- `target_weight_kg` preenchido;
- ao menos um peso em `weight_entries`;
- objetivo coerente: para `lose_weight` o peso atual é maior que a meta; para `gain_*` é menor.

**Texto:**
- "Faltam X kg" usa o peso mais recente, com uma casa decimal.
- Se a meta já foi atingida, o texto vira *"Você chegou na sua meta. Quer ver sua evolução?"*.
- Sem meta, o dia 5 não sai.

## 4. Regras globais

1. **Opt-in do sistema.** Só envia para aparelhos com token válido. Não há push sem permissão do iOS ou do Android 13+.
2. **Preferência no app.** "Lembretes" em Perfil › Notificações, ligada por padrão para quem deu permissão. Desligar interrompe a cadência inteira.
3. **No máximo um push de reengajamento por dia por usuário.** Se dois passos coincidirem, sai o mais tardio da cadência.
4. **Vários aparelhos.** O push vai para todos os tokens ativos do usuário. A deduplicação é por usuário e passo, não por aparelho.
5. **Sessão.** O logout remove o token daquele aparelho. A exclusão de conta apaga tudo em cascata.
6. **Conta nova.** Quem nunca fez nenhum registro não entra nesta cadência. O onboarding é outra conversa.
7. **Pós-30.** Silêncio até um novo registro abrir outro episódio.
8. **Kill switch.**
   - `PUSH_REENGAGEMENT_ENABLED` (padrão `false`).
   - `PUSH_REENGAGEMENT_DRY_RUN` (padrão `true`): calcula e grava o que seria enviado, mas não chama o Expo.
   - `PUSH_REENGAGEMENT_ALLOWLIST`: ids internos, para testar antes de abrir para todos.

## 5. Mensagens

Cada passo tem um modelo com variáveis, por exemplo `{almoco_horario}`, `{refeicao_nome}`, `{refeicao_kcal}`, `{sequencia}` e `{kg_faltando}`.

**Formato:**
- título curto, por exemplo "CalorIA";
- corpo com até cerca de 110 caracteres;
- uma pequena variação aleatória, entre duas ou três frases por passo, para não soar robótico.

**Sem dados sensíveis na notificação.** Peso e meta só aparecem se a pessoa ativar "mostrar números nos lembretes". O padrão é desligado. Com a opção desligada, o dia 5 vira *"Que tal ver como está sua evolução?"*, porque a notificação aparece na tela bloqueada.

**Payload.** Carrega `{ kind: 'reengagement', step, deep_link }`. O deep link usa as rotas que já existem: `Scanner/Capture`, `Diet`, `Evolution`, `Coach` e `Dashboard`.

## 6. Arquitetura

### 6.1 Banco (migrations novas)

**`034_push_devices.sql`:** tabela `push_devices`.
- Colunas: `id`, `user_id` (FK `auth.users` com cascata), `expo_token` (único), `platform`, `timezone`, `app_version`, `created_at`, `last_seen_at`, `disabled_at`.
- RLS fechada. O acesso é só pelo backend.

**`035_push_reengagement.sql`:**
- `profiles.target_weight_kg` (`NUMERIC(5,2)` com CHECK de 20 a 400);
- `profiles.push_reminders_enabled` (padrão `true`);
- `profiles.push_show_numbers` (padrão `false`);
- tabela `push_sends`:
  - colunas: `user_id`, `episode_date` (data do último registro), `step`, `sent_at`, `status` (`sent`, `dry_run`, `skipped`, `failed`), `reason`, `ticket_ids` e `opened_at`;
  - `UNIQUE(user_id, episode_date, step)`.

**Função SQL `user_last_registro(user_id)`** (ou uma view) que devolve a data do último registro. Índices de apoio: `meals(user_id, meal_date)` já existe; `weight_entries(user_id, date)` também. Conferir a necessidade de `diet_meals.completed_at`.

### 6.2 Backend

**`POST /push/devices`:** recebe `{ token, platform, timezone, app_version }` com autenticação. Faz upsert pelo token: se o token já pertencia a outro usuário, ele é reatribuído (aparelho compartilhado).

**`DELETE /push/devices/:token`:** chamado no logout.

**`POST /push/opened`:** recebe `{ step, episode_date }` e grava `opened_at`, para medição.

**Motor de elegibilidade:** função **pura** `nextReengagementStep(userState, nowUtc)`, que decide se algum passo é devido agora e com que mensagem.
- Recebe: último registro, histórico dos 7 dias, sequência, plano de hoje, pesos, meta, fuso, preferências, passos já enviados no episódio.
- Devolve: `{ step, title, body, deep_link } | null`, com o motivo quando é `null`.
- É o coração da spec, coberto por uma tabela grande de testes.

**Endpoint do agendador:** `POST /internal/push/reengagement/tick`, protegido por segredo (`CRON_SECRET`).
- Busca em lote os usuários com token ativo, preferência ligada, ao menos 1 registro e menos de 31 dias parados.
- Monta o estado de cada um e chama o motor.
- Grava `push_sends`: o `UNIQUE` garante uma vez só, mesmo com dois ticks concorrentes.
- Envia pela Expo Push API em lotes de 100.

**Agendamento:** Vercel Schedules (`schedules` em `vercel.json`) a cada 15 minutos no ambiente de produção.

**Recibos:** um job a cada hora lê os recibos do Expo dos tickets das últimas 24 h e marca `disabled_at` nos tokens com `DeviceNotRegistered`.

**Limite de duração:** o tick precisa caber em 300 s. Com o volume atual, isso sobra. A consulta por lote fica pronta para paginar se crescer.

### 6.3 App

- **Dependência:** `expo-notifications`. Ela muda o fingerprint nativo (§7).
- **Pedido de permissão em dois passos.**
  - Depois do **primeiro registro salvo**, aparece uma folha própria: "Quer que o CalorIA te lembre na hora das refeições?".
  - Só depois do "Sim" vem o diálogo do sistema.
  - Quem recusar vê de novo depois de 14 dias, no máximo duas vezes.
- **Token.** Obter o token Expo, registrar com o fuso e reenviar quando o app volta ao primeiro plano, se o fuso ou o token mudou.
- **Logout:** remove o token.
- **Toque na notificação:** navega pelo deep link e chama `POST /push/opened`. Com o app fechado, o roteamento espera a navegação montar, como o link de convite já faz.
- **Perfil:**
  - opção "Notificações": lembretes ligados/desligados e "mostrar números";
  - campo "Meta de peso" no editar perfil.
- **Android:** canal `lembretes` com importância padrão.

### 6.4 Credenciais e nativo

**iOS:**
- capability **Push Notifications** no App ID e `aps-environment` no entitlement;
- chave APNs (.p8) no EAS (`eas credentials`).

**Android:**
- projeto Firebase com FCM;
- `google-services.json` no build EAS, como secret de arquivo, nunca no repositório;
- chave de conta de serviço do FCM v1 no EAS;
- permissão `POST_NOTIFICATIONS`.

## 7. Implantação

1. **Backend e migrations primeiro, em dry-run.** O app ainda não registra tokens, então nada acontece.
2. **Build de loja novo (iOS e Android)** com `expo-notifications`.
   - O fingerprint muda, então os builds antigos não recebem esse código por OTA.
   - Atualizar `app/ota-legacy-runtimes.json` conforme o processo de `docs/ota-updates.md`.
3. **Com o build nas lojas, dry-run em produção por 7 dias.**
   - Ler `push_sends` e conferir volume por passo, horários e textos gerados.
4. **Liberar por etapas:**
   - primeiro a allowlist interna (`PUSH_REENGAGEMENT_DRY_RUN=false` + allowlist);
   - depois todos.
5. **Medir:**
   - taxa de abertura por passo (`opened_at`);
   - retorno em até 48 h, ou seja, um registro novo depois do push.
   - Passo com abertura muito baixa e opt-out alto é revisto.

## 8. Fora de escopo

- Pushes sociais (curtida, comentário, amizade, desafio). A infraestrutura fica pronta para eles, mas a spec é separada.
- Coach preenchendo a meta de peso pela conversa.
- Push de onboarding para quem nunca registrou.
- Otimização de horário por aprendizado, como o horário em que a pessoa costuma abrir o app.

## 9. Decisões tomadas aqui (revisar)

1. **Dia 2.** O intervalo da tabela fica, e o texto passa a falar da sequência que **parou ontem** (§3.4). A alternativa é mover o aviso de "acaba hoje" para as 19h do dia 1.
2. **Dia 7.** Sai no primeiro domingo às 10h a partir do dia 7. Se o domingo cair depois do dia 13, ele é pulado e a cadência vai para o dia 14.
3. **"Registra com frequência":** pelo menos 4 de 7 dias.
4. **Números (peso, kg) na notificação:** desligados por padrão, por privacidade na tela bloqueada.
5. **Silêncio noturno:** das 21h às 8h.
6. **No máximo um push de reengajamento por dia.**
