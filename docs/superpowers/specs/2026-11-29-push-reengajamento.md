# Push de reengajamento por dias parados

Data: 29/11/2026 (revisão 2). Base: `origin/main` `f4a000d`.

Plano: [2026-11-29-push-reengajamento.md](../plans/2026-11-29-push-reengajamento.md).

Status: **proposta**.

O que mudou em relação à revisão 1:

- O trabalho foi dividido em **duas frentes paralelas** (backend e app), ligadas por um contrato fechado nesta spec (§7).
- Entraram as **regras contra flood** (§5). Nenhum push atrasado é enviado, nunca. Quem já está parado no lançamento entra na cadência sem receber os passos que "perdeu".

## 1. Objetivo

Trazer de volta quem parou de registrar. A cadência é curta e se apoia na rotina da própria pessoa: o horário do almoço do plano, a refeição do dia, a meta de peso e o coach. Depois do dia 30, o app fica em silêncio até a pessoa voltar.

Hoje o CalorIA não tem push nenhum. Esta spec cobre:

- a infraestrutura de push: token por aparelho, envio pelo Expo e credenciais;
- o motor de reengajamento.

Os pushes sociais (curtida, comentário, amizade) usam a mesma infraestrutura, mas ficam para uma spec própria. Mesmo assim, já entram no limite diário de §5.

## 2. A cadência (intervalos adotados como estão)

| Dia parado | Quando (fuso do usuário) | Mensagem de exemplo, adaptada aos dados | Condição | Abre |
|---|---|---|---|---|
| 1 | Horário do almoço do plano; sem plano, 12h30 | "Já almoçou? Uma foto do prato e o CalorIA calcula tudo." | Só quem registra com frequência (§3.3) | Scanner |
| 2 | 19h | Sequência que acabou de quebrar (§3.4) | Sequência ≥ 3 | Scanner |
| 3 | Horário de uma refeição do plano de hoje | "Seu jantar de hoje no plano: frango com legumes, 520 kcal." | Plano ativo | Dieta (hoje) |
| 5 | 18h | "Faltam 3,2 kg para sua meta. Quer ver sua evolução?" | Meta e peso registrados | Evolução |
| 7 | Primeiro domingo às 10h a partir do dia 7 | "Uma semana sem registros. Recomeçar leva 10 segundos: tire uma foto da próxima refeição." | Todos | Scanner |
| 14 | 12h | "O coach está aqui se quiser ajustar seu plano. Ele refaz de acordo com sua rotina atual." | Todos | Coach |
| 30 | 12h | "Sua conta e seu histórico continuam aqui quando quiser voltar." | Todos. É o último push; depois vem silêncio | Dashboard |

Os textos finais saem de modelos com variáveis (§6). O produto revisa antes de ligar.

## 3. Definições

### 3.1 Registro

Conta como registro:

- uma refeição salva no diário (`meals`, vinda do scanner, do registro manual ou do cartão do coach);
- uma refeição do plano marcada como feita (`diet_meals.completed_at`);
- um peso (`weight_entries`).

Abrir o app, conversar com o coach ou só analisar uma foto sem salvar **não** conta como registro. O uso do app sem registro entra na regra anti-flood R5 (§5).

### 3.2 Dia parado e episódio

**Último registro** é a maior data local entre os registros:

- `meal_date`, para refeições do diário;
- a data local de `completed_at`, para refeições do plano;
- a data local de `created_at`, para pesos.

**Dia parado N** é o dia local em que `hoje − último registro = N`.

**Episódio** é um período de inatividade, identificado pela data do último registro.

- Cada passo sai no máximo uma vez por episódio.
- Qualquer registro encerra o episódio.

### 3.3 "Registra com frequência" (dia 1)

Registro em pelo menos 4 dos 7 dias anteriores ao último registro, contando com ele. É uma constante. Quem não passa nesse filtro não recebe o dia 1, e a cadência continua normalmente a partir do dia 2.

### 3.4 Sequência (dia 2)

A sequência (`streaks`) só avança quando uma refeição do plano é marcada. No dia 2 ela já quebrou, porque o dia 1 passou sem registro.

O intervalo continua o mesmo; o texto se ajusta à realidade: *"Sua sequência de 6 dias parou ontem. Um registro hoje começa a próxima."*

O envio exige que `current_streak` gravado seja ≥ 3 e que `last_active_date` seja igual ao último registro do episódio.

### 3.5 Fuso e horários

- **Fuso:** vem do aparelho (IANA). O app envia o fuso ao registrar o token e ao voltar para o primeiro plano. Sem fuso, vale `America/Sao_Paulo`.
- **Agendador:** roda a cada 15 minutos. Um passo é devido quando o horário local alvo cai na janela `[agora − 15 min, agora)`.
- **Horário do plano:** vem de `time_suggestion` da refeição no dia de hoje do plano ativo.
  - Dia 1 usa o almoço.
  - Dia 3 usa a próxima refeição que ainda está à frente, de preferência o jantar. Um horário antes das 8h é ignorado.
- **Silêncio noturno:** nada sai entre 21h e 8h no horário local.

### 3.6 Meta de peso (dia 5)

É um campo novo e opcional, `profiles.target_weight_kg`, editável no Perfil.

O dia 5 exige três coisas:

- a meta;
- pelo menos um peso registrado;
- um objetivo coerente: em `lose_weight`, o peso atual está acima da meta; em `gain_*`, abaixo.

A frase "Faltam X kg" usa o peso mais recente, com uma casa decimal. Se a meta já foi atingida, o texto vira *"Você chegou na sua meta. Quer ver sua evolução?"*.

## 4. Regras globais

1. Só recebe push quem tem token válido, ou seja, deu permissão no sistema.
2. Existe a preferência "Lembretes" (Perfil › Notificações), ligada por padrão. Quando desligada, interrompe a cadência inteira.
3. Com vários aparelhos, cada push vai para todos os tokens ativos. A deduplicação é por usuário e passo.
4. O logout remove o token do aparelho. A exclusão da conta apaga tudo em cascata.
5. Quem nunca fez nenhum registro fica fora dessa cadência.
6. Depois do dia 30, silêncio até um novo episódio começar.
7. Interruptores:
   - `PUSH_REENGAGEMENT_ENABLED`, padrão `false`;
   - `PUSH_REENGAGEMENT_DRY_RUN`, padrão `true`;
   - `PUSH_REENGAGEMENT_ALLOWLIST`, com uma lista de ids.

## 5. Regras contra flood

O pior cenário é um usuário receber vários pushes de uma vez, ou receber em sequência mensagens que já não fazem sentido. Isso pode acontecer no lançamento, depois de uma queda do agendador, na troca do dry-run para o envio real ou na primeira vez que alguém instala o build com push. Todas as regras abaixo são verificadas pelo motor e pelo serviço de envio, com testes próprios.

**R1. Push perdido nunca é enviado depois (sem "atrasados").**

- Um passo só pode sair dentro da própria janela de 15 minutos, no próprio dia parado.
- Se a janela passou e o passo não saiu, por agendador fora, deploy, falta de token ou flag desligada, ele é registrado como `skipped` (motivo `missed_window`) ou simplesmente não existe. **Ele nunca é recuperado.**
- O tick não olha para trás: só avalia o passo cujo horário está na janela atual.

**R2. Entrada sem passado (lançamento e instalação nova).**

- A primeira vez que o motor "vê" um usuário num episódio é o **ponto de entrada**. Isso acontece no primeiro tick depois de o envio ser ligado ou do primeiro token do usuário.
- Todos os passos de dias **anteriores ou iguais** ao dia parado do ponto de entrada são gravados como `skipped` (motivo `enrolled_mid_episode`).
- O usuário só recebe passos de dias **futuros**.
- Exemplo: alguém parado há 10 dias quando o push é lançado não recebe os dias 1 a 7 nem nada no dia 10. O primeiro push dele é o do dia 14.
- O ponto de entrada fica gravado em `push_enrollments(user_id, episode_date, enrolled_at, enrolled_day)`.

**R3. No máximo 1 push por usuário por dia local, e pelo menos 18 h entre dois pushes quaisquer.**

- O limite vale para todos os tipos de push, incluindo os sociais no futuro.
- Se dois passos competirem no mesmo dia, sai o mais tardio da cadência, e o outro vira `skipped` (motivo `daily_cap`).

**R4. Revalidação imediatamente antes de enviar.**

- Logo antes de chamar o Expo, o serviço relê o último registro e a preferência do usuário.
- Se a pessoa registrou algo entre o cálculo e o envio, ou desligou os lembretes, o passo é cancelado (`skipped`, motivo `became_active`).

**R5. Quem está usando o app não recebe lembrete.**

- Se algum aparelho do usuário abriu o app nas últimas 12 h (`push_devices.last_seen_at`, atualizado quando o app vai para o primeiro plano), o passo do dia é pulado (`skipped`, motivo `recently_open`).
- O passo pulado não é adiado para depois (R1).

**R6. Troca de dry-run para envio real.**

- Os passos gravados como `dry_run` contam como "já feitos" no episódio e nunca são enviados de verdade.
- A troca para o envio real só afeta passos que ainda vão acontecer.

**R7. Disjuntor global.**

- Cada tick calcula quantos envios faria antes de enviar qualquer coisa.
- Se esse número passar de `PUSH_TICK_MAX_SENDS` (padrão 500), **nenhum envio é feito naquele tick**:
  - os passos são gravados como `skipped` (motivo `circuit_breaker`);
  - um erro é logado com o total.
- Um pico desses indica bug ou dado inconsistente, e é melhor perder uma janela que disparar em massa.
- Dentro de um tick normal, os envios saem espalhados em até 5 minutos (jitter por usuário), para não chegarem todos no mesmo segundo.

**R8. Aparelho e conta.**

- Um token reatribuído para outra conta (aparelho compartilhado) herda o ponto de entrada **da conta nova** (R2).
- Um token da conta antiga não recebe nada depois do logout (regra global 4).

## 6. Mensagens

- Há um modelo por passo, com variáveis (`{almoco_horario}`, `{refeicao_nome}`, `{refeicao_kcal}`, `{sequencia}`, `{kg_faltando}`) e 2 ou 3 variações.
- O título é curto. O corpo tem até cerca de 110 caracteres.
- Peso e quilos só aparecem se a opção "mostrar números nos lembretes" estiver ligada. Ela é desligada por padrão, porque a mensagem aparece na tela bloqueada. Sem a opção, o dia 5 vira "Que tal ver como está sua evolução?".

## 7. Contrato entre as frentes (fechado aqui; mudanças só por esta spec)

As duas frentes implementam contra este contrato e o testam com os fixtures em `docs/superpowers/specs/fixtures/push-contract/` (JSON). O backend e o app leem os mesmos arquivos nos testes de contrato.

### 7.1 API

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| `POST` | `/push/devices` | `{ token: "ExponentPushToken[...]", platform: "ios"\|"android", timezone: string, app_version: string }` | `204` |
| `POST` | `/push/devices/seen` | `{ token, timezone }`, chamado ao voltar para o primeiro plano | `204` |
| `DELETE` | `/push/devices/:token` | — | `204` (idempotente) |
| `POST` | `/push/opened` | `{ send_id: uuid }` | `204` |
| `GET` / `PATCH` | `/users/me` | Campos novos: `target_weight_kg: number\|null` (20–400), `push_reminders_enabled: boolean`, `push_show_numbers: boolean` | Perfil, como hoje |

Os erros seguem o padrão `{ error, message }`. Token malformado recebe `422 INVALID_PUSH_TOKEN`.

### 7.2 Payload da notificação

```json
{ "kind": "reengagement", "send_id": "uuid", "step": 1, "deep_link": "scanner" }
```

`deep_link` aceita: `scanner`, `diet_today`, `evolution`, `coach`, `dashboard`. O app ignora `kind` e `deep_link` que não conhecer.

### 7.3 Android

Usar o canal `lembretes`.

## 8. Arquitetura

### 8.1 Banco

- **`034_push_devices.sql`:** cria `push_devices`.
  - Colunas: `id`, `user_id` com FK em cascata, `expo_token` único, `platform`, `timezone`, `app_version`, `created_at`, `last_seen_at`, `disabled_at`.
  - RLS fechada.
- **`035_push_reengagement.sql`:**
  - adiciona em `profiles` os campos `target_weight_kg`, `push_reminders_enabled` e `push_show_numbers`;
  - cria `push_enrollments` (`user_id`, `episode_date`, `enrolled_at`, `enrolled_day`), com `UNIQUE(user_id, episode_date)`;
  - cria `push_sends`, com:
    - colunas `id`, `user_id`, `kind`, `episode_date`, `step`, `planned_for`, `sent_at`, `status`, `reason`, `ticket_ids` e `opened_at`;
    - status possíveis: `sent`, `dry_run`, `skipped`, `failed`;
    - `UNIQUE(user_id, episode_date, step)` para o reengajamento;
    - índice `(user_id, sent_at)` para R3.
- **Função `user_last_registro(user_id, tz)`.**

### 8.2 Backend

- **Rotas de §7.1.**
- **`nextReengagementStep(state, nowUtc)`:** função **pura** que aplica a cadência e as regras R1, R2, R3 e R5. É o núcleo, coberto por uma tabela grande de testes.
- **Serviço de tick:**
  1. monta o estado em lote;
  2. grava a entrada (R2);
  3. calcula os envios;
  4. aplica o disjuntor (R7);
  5. grava `push_sends` (o `UNIQUE` evita duplicar);
  6. revalida (R4);
  7. envia pela Expo Push API em lotes de 100, com jitter.
- **Endpoints internos:**
  - `POST /internal/push/reengagement/tick`, a cada 15 min;
  - `POST /internal/push/receipts`, a cada hora.

  Os dois são protegidos por `CRON_SECRET` e rodam via Vercel Schedules.
- **Recibos:** `DeviceNotRegistered` faz o backend preencher `disabled_at` no aparelho.

### 8.3 App

- **Notificações:** `expo-notifications`, que muda o fingerprint e só chega por build de loja.
- **Permissão em dois passos:**
  - depois do **primeiro registro salvo**, uma folha própria pergunta: "Quer que o CalorIA te lembre na hora das refeições?";
  - só depois disso aparece o diálogo do sistema;
  - quem recusar vê a folha de novo depois de 14 dias, no máximo mais duas vezes.
- **Token e fuso:** registrar o token com o fuso. Ao voltar para o primeiro plano, chamar `/push/devices/seen`. No logout, chamar `DELETE`.
- **Toque na notificação:** abre a tela do deep link e chama `/push/opened`.
- **Perfil:**
  - tela Perfil › Notificações, com os toggles;
  - campo "Meta de peso".

### 8.4 Credenciais

- **iOS:** capability Push Notifications, `aps-environment` e chave APNs no EAS.
- **Android:** Firebase com FCM, a chave FCM v1 no EAS, `google-services.json` como secret de arquivo do EAS e a permissão `POST_NOTIFICATIONS`.

## 9. Implantação

1. **Frentes paralelas.** Backend e app são desenvolvidos ao mesmo tempo contra o contrato §7. Ver o plano.
2. **Backend em produção primeiro:** flags padrão, com o envio desligado.
3. **App:**
   - a parte JS sem nativo (Perfil e meta) sai por OTA;
   - o build de loja leva o push.
4. **Dry-run em produção por 7 dias, com o build publicado.** Conferir em `push_sends`:
   - volume por passo e por motivo de `skipped`;
   - que **nenhum** usuário teria mais de 1 push por dia;
   - que o primeiro tick depois de ligar não teria disparado em massa (R2, R7).
5. **Liberação gradual:** primeiro a allowlist interna, com envio real, depois todos.
6. **Medição:** abertura por passo e registro novo em até 48 h. Passo com abertura baixa e opt-out alto deve ser revisto.

## 10. Fora de escopo

- Pushes sociais. Mesmo assim, já respeitam R3 quando vierem.
- O coach preencher a meta.
- Push de onboarding para quem nunca registrou.
- Horário aprendido.

## 11. Decisões tomadas aqui (para revisar)

1. **Dia 2:** fica no mesmo intervalo, com o texto "parou ontem" (§3.4).
2. **Dia 7:** sai no primeiro domingo às 10h a partir do dia 7. Se esse domingo cair depois do dia 13, o dia 7 é pulado.
3. **Frequência:** "registra com frequência" significa pelo menos 4 de 7 dias.
4. **Números:** os números na notificação ficam desligados por padrão.
5. **Silêncio noturno:** das 21h às 8h.
6. **Regras R1 a R8:**
   - entrada sem passado;
   - 1 push por dia e pelo menos 18 h entre dois;
   - pular, e não adiar, o passo de quem abriu o app nas últimas 12 h;
   - disjuntor de 500 envios por tick.
