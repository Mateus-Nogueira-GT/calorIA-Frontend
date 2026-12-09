# Operação da camada de IA

Referência rápida para quem opera o backend. Spec: `docs/superpowers/specs/2026-09-09-guardrails-ia-coach-design.md`.

## Variáveis de ambiente

| Var | Default | Efeito |
|---|---|---|
| `OPENAI_MODEL` | `openai/gpt-6.1-sol` | chat do coach |
| `OPENAI_DIET_MODEL` | = `OPENAI_MODEL` | geração de dias (7 chamadas/dieta) |
| `OPENAI_VISION_MODEL` | `openai/gpt-6.1-sol` | scanner |
| `OPENAI_VISION_DETAIL` | `high` | detalhe das fotos do scanner. Aceita `low` para voltar à política anterior |
| `OPENAI_VISION_PROMPT` | `v3` | versão do prompt da visão do scanner (`v3` ou `v4`). Fica em `v3` até a aceitação do `v4` |
| `OPENAI_VISION_REASONING_EFFORT` | `low` | esforço de raciocínio da visão (`low`, `medium` ou `high`); define também o teto de saída: 4000, 8000 e 12000 tokens |
| `OPENAI_FALLBACK_MODELS` | vazio | fallbacks do OpenRouter (CSV) |
| `AI_DAILY_TOKEN_CAP` | `200000` | teto diário de tokens por usuário, contado **separado** para o coach (`chat` + `transcribe` + `speech`) e para a visão (`vision`) → 429 `AI_QUOTA_EXCEEDED` com `details.retryAt` |
| `AI_DIET_DAILY_TOKEN_CAP` | `400000` | teto diário da geração de dieta (`diet_day`), separado do coach. Estimativa de ~2 dietas completas no pior caso (7 × 20k de saída + prompt); ajustar pelo consumo real (consulta abaixo). Estourado: o job falha com `AI_QUOTA_EXCEEDED`, o chat segue |
| `RUN_AI_EVALS` | vazio (desligado) | opt-in do eval `src/evals/coach-tool-decision.eval.test.ts` — chama o modelo de verdade para checar a decisão de tool call; sem a variável o arquivo aparece como skipped. Nunca liga sozinho no CI nem no `npm test` normal |
| `EVAL_MODEL` | `openai/gpt-5-mini` | modelo usado pelo eval acima quando `RUN_AI_EVALS=1` |

Rodar o eval com uma chave real: `cd backend && RUN_AI_EVALS=1 npx vitest run src/evals`.

## Códigos de erro que envolvem IA

| Código | HTTP | Onde | Persistiu algo? |
|---|---|---|---|
| `AI_TRUNCATED` | 502 | chat | não |
| `AI_CONTENT_FILTERED` | 422 | chat | não |
| `HISTORY_WRITE_FAILED` | 500 | chat | não (o app reenvia) |
| `AI_QUOTA_EXCEEDED` | 429 | chat, step, scanner | não |
| `ALLERGEN_IN_OUTPUT` / `DAY_VALIDATION_FAILED` / `RECONCILE_FAILED` | 502 | step | job → `failed`; dia NÃO persistido; `/retry` continua do mesmo dia |
| `DIET_STEP_FAILED` | 502 | step | idem, por erro de IA/rede |

Recusas por segurança (menor de idade, condição de saúde, IMC < 18,5 com déficit) **não são erros**: voltam como texto do coach com status `collecting`.

**Por que separado (28/10):** o teto somava todas as features. Uma dieta (gratuita) consumia o teto e o coach (pago) passava a responder 429 pelo resto do dia. O 429 sai antes da cobrança: a reserva de crédito é liberada.

Consumo real de uma dieta, para calibrar `AI_DIET_DAILY_TOKEN_CAP`:

```sql
SELECT job_id, SUM(total_tokens) AS tokens
FROM ai_usage WHERE feature = 'diet_day' AND created_at >= NOW() - interval '30 days'
GROUP BY job_id ORDER BY tokens DESC LIMIT 20;
```

## Coach antenado aos registros (04/11)

- **Contexto:** o coach recebe os registros do dia (até 8, com nome, peso, valores e uma `ref` de 6 caracteres) e o último peso da Evolução.
- **Tempo da conversa:** as mensagens novas guardam `at`. O modelo vê `[dd/mm hh:mm]` e, depois de mais de 6 h sem atividade, um marcador de retomada. O app nunca vê nenhum dos dois.
- **Tool `update_logged_meal`:** corrige um registro de hoje ou de ontem, no mesmo peso, depois da confirmação do usuário. Fica no log como `Registro corrigido pelo coach`. Atenção: ela também marca `tool_called = TRUE` em `ai_usage`, então a consulta "Loop de geração" abaixo passa a contar correções. Antes de concluir que há um loop de dieta, confira se a conversa gerou job (`diet_jobs.conversation_id`).

## Varredura ampla do coach (05/11)

- **Proposta em vez de gravação:** o app novo manda `client_features: ['meal_proposal']`. Com essa marca, o coach usa `propose_meal_correction`, que não grava nada: o app mostra o cartão e grava pelo `PATCH /food-log/meals/:id` quando o usuário toca em "Atualizar registro". Fica no log como `Correção proposta pelo coach`. Apps sem o OTA continuam com `update_logged_meal`, que grava direto (`Registro corrigido pelo coach`). As duas marcam `tool_called = TRUE`, o mesmo aviso de 04/11 sobre a consulta de loop.
- **Janela da correção:** hoje e os 6 dias anteriores. O atalho do Diário leva a ref no rascunho.
- **Contexto:**
  - plano de hoje com os itens;
  - totais do diário dos 6 dias anteriores;
  - um peso só;
  - o restante do dia sem número negativo;
  - teto de 3.600 caracteres.
- **Lista do que o coach não faz:** registrar, apagar, marcar, gravar peso e trocar item. Ele indica o caminho no app.
- **Histórico:** o `GET` devolve `created_at` e as últimas 200 mensagens. A gravação guarda as últimas 400.
- **Custo:** o prompt cresceu até cerca de 800 caracteres. Acompanhe a média de `prompt_tokens` do `chat` em `ai_usage` na primeira semana.

## Ações do coach com cartão (05/11)

- **Marcas:** o app manda `client_features` com `log_meal`, `log_weight` e `complete_plan_meal`. Para cada marca, o coach ganha uma tool de proposta:
  - `propose_log_meal`;
  - `propose_log_weight`;
  - `propose_complete_plan_meal`.
- **Nenhuma delas grava.** A resposta traz `action_proposal`, e o app grava quando o usuário toca no cartão:
  - refeição: `POST /food-log`;
  - peso: `POST /weight`;
  - refeição do plano: `PATCH /diets/meals/:id/toggle` com `completed: true`.
- **Log:** `Ação proposta pelo coach: <tool>`. Todas marcam `tool_called = TRUE`, então valem os mesmos avisos sobre a consulta de loop.
- **Sem as marcas** (app sem o OTA), o coach indica o caminho no app, como no PR #96.
- **Toggle com `completed`:** define o estado em vez de inverter, e o streak só é creditado quando a refeição passa de pendente para feita.

## Dúvida do scanner (05/11)

- A análise devolve `alternatives`. O cache passou para `items-weight-alt-v3`.
- A migração `025_meal_items_scan.sql` (manual) guarda `ai_confidence` e `ai_alternatives` no item, com `source = 'ai_vision'`. Sem ela, o registro é gravado como antes.
- O coach vê os registros duvidosos como `(scanner, confiança N%; podia ser: …)`.

## Lock em voo do `/step` (OP1)

`POST /diets/jobs/:id/step` tem rate limit de **30 requisições/minuto** (por usuário, não por
aparelho). Além disso, a migração `017_diet_jobs_step_lock.sql` adiciona `step_started_at` e
`step_token` a `diet_jobs`: um lock otimista que evita duas chamadas de IA simultâneas para o
mesmo dia quando dois aparelhos (ou o app reaberto) fazem polling ao mesmo tempo. O lock expira
após **300 segundos** — o mesmo teto do `maxDuration` da function — e `step_token` (UUID opaco)
identifica o dono atual, para que um chamador atrasado não libere ou marque `failed` o lock de
quem já reassumiu o job.

## Consultas de alerta (SQL Editor do Supabase)

```sql
-- Loop de geração: mais de uma tool call na mesma conversa em 10 minutos
SELECT conversation_id, COUNT(*) AS tool_calls, MIN(created_at), MAX(created_at)
FROM ai_usage
WHERE feature = 'chat' AND tool_called = TRUE AND created_at >= NOW() - interval '10 minutes'
GROUP BY conversation_id
HAVING COUNT(*) > 1;

-- Truncamentos do chat nas últimas 24h (se subir, o max_tokens do retry está curto)
SELECT COUNT(*) FROM ai_usage
WHERE feature = 'chat' AND finish_reason = 'length' AND created_at >= NOW() - interval '24 hours';

-- Dias regenerados pelos guardrails (2 chamadas diet_day para o mesmo job em < 5 min)
SELECT job_id, COUNT(*) FROM ai_usage
WHERE feature = 'diet_day' AND created_at >= NOW() - interval '1 day'
GROUP BY job_id HAVING COUNT(*) > 7;

-- Usuários perto do teto diário
SELECT user_id, SUM(total_tokens) AS used FROM ai_usage
WHERE created_at >= NOW() - interval '24 hours'
GROUP BY user_id HAVING SUM(total_tokens) > 150000 ORDER BY used DESC;
```

## Qualidade visual do scanner

O scanner pede `detail: high` na análise quando não há resultado em cache.
A opção vale para as rotas de conta e convidado. O nível de detalhe separa as chaves
de cache, inclusive para `NOT_FOOD`. A configuração `OPENAI_VISION_DETAIL=low`
volta a usar as chaves anteriores. O detalhe mais alto pode alterar o uso de tokens
e a latência. Verifique ambos em conjunto com as taxas de 422 e 502.

### Correção de porção pelo usuário

A migração `036_meal_items_ai_estimate.sql` guarda o peso e as kcal originais da IA em
`meal_items.ai_weight_grams` e `meal_items.ai_calories`. Itens com essa estimativa têm
`source = 'ai_vision'`; o PATCH preserva os valores originais. Ordem de aplicação:

1. Aplique a `036` no Supabase (idempotente; sem ela o app grava como antes).
2. Faça o deploy do backend e depois publique o app. Só itens novos têm a estimativa.

Consulta (positivo = a IA subestima):

```sql
-- Correção de porção por dia, últimos 30 dias
SELECT
  m.meal_date AS dia,
  COUNT(*) AS itens,
  ROUND(100.0 * COUNT(*) FILTER (WHERE mi.quantity_g <> mi.ai_weight_grams) / COUNT(*), 1) AS pct_corrigidos,
  ROUND(AVG(100.0 * ABS(mi.quantity_g - mi.ai_weight_grams) / NULLIF(mi.ai_weight_grams, 0)), 1) AS erro_abs_peso_pct,
  ROUND(AVG(100.0 * (mi.quantity_g - mi.ai_weight_grams) / NULLIF(mi.ai_weight_grams, 0)), 1) AS vies_peso_pct,
  ROUND(AVG(100.0 * (mi.calories - mi.ai_calories) / NULLIF(mi.ai_calories, 0)), 1) AS vies_kcal_pct
FROM meal_items mi
JOIN meals m ON m.id = mi.meal_id
WHERE mi.ai_weight_grams IS NOT NULL
  AND m.meal_date >= CURRENT_DATE - 30
GROUP BY 1
ORDER BY 1 DESC;
```

O dia vem de `meals.meal_date` (data local do usuário), não de `meal_items.created_at`:
o PATCH apaga e reinsere o item, o que move o `created_at`. As colunas `ai_*` são
`NUMERIC(8,2)`, a mesma precisão de `quantity_g`, então item intocado compara igual.

Use esta consulta, não a aproximada anterior (cruzar `scan_cache` com `meal_items` por nome,
confiança e horário). A aproximada subestima as correções: itens em que o usuário trocou o
alimento ou digitou as kcal são salvos como manuais e somem do cruzamento.

## Manutenção — `scan_cache` cresce sem limite

A janela de 24h do cache de foto (`018_scan_cache.sql`) só é aplicada na LEITURA
(`readCache`, `WHERE created_at > NOW() - interval '24 hours'`); toda escrita é um `UPSERT`
(`ON CONFLICT ... DO UPDATE`) e nada nunca apaga uma linha. Uma linha que sai da janela não é
removida — fica permanentemente inacessível (nenhuma leitura a alcança mais) e continua ocupando
espaço. Rode periodicamente até isso ser automatizado (ex.: cron/job agendado):

```sql
DELETE FROM scan_cache WHERE created_at < NOW() - interval '7 days';
```

## Tabela de referência do scanner

Para os alimentos preparados mais comuns (50 linhas da TACO em `foods`, coluna
`scanner_key`), o scanner usa a tabela: o modelo estima o peso e escolhe a chave
(`referenceKey`); calorias e macros saem de tabela × peso e a resposta traz
`nutritionSource: 'table'` e a medida caseira (`householdMeasure`). Fora da tabela,
ou sem chave, vale a estimativa do modelo (`nutritionSource: 'ai'`). O kcal da
tabela não passa pela correção 4/4/9; teto, arredondamento e não-negativos continuam.

- **Aplicação:** `037_foods_scanner_reference.sql` manualmente no SQL Editor do
  Supabase. Nenhuma outra migração é necessária antes ou depois. O scanner relê a
  tabela a cada 10 min, então a 037 é percebida em até 10 min, sem redeploy.
- **Medidas de frutas:** só pela parte comestível (a TACO é por 100 g comestíveis). Medidas de unidade com casca, caroço ou semente foram trocadas por uma medida IBGE só de polpa (banana fatia, laranja gomo, abacate colher de sopa) ou ficam NULL quando não há (mamão, melancia, manga). Se a 037 já foi aplicada, reexecutá-la atualiza as colunas de porção (o `ON CONFLICT` as atualiza).
- **Sem a 037:** o scanner se comporta como no Plano 2 (sem `referenceKey`, sem
  `nutritionSource`), sem erro.
- **Só com `OPENAI_VISION_PROMPT=v4`.** Com `v3` a tabela é ignorada.
- **Trava de ativação:** não ligar `OPENAI_VISION_PROMPT=v4` junto com a 037 em
  produção até a rodada `holdout` de `docs/qa/scanner-porcao/resultado-plano-3.md`
  passar no aceite da spec (erro relativo de kcal ao menos 20% menor que o plano 2,
  sem piora nas omissões).
- **Desativar um alimento:** `UPDATE foods SET is_active = FALSE WHERE scanner_key = '...'`.
  Reaplicar a 037 não reativa a linha (o `ON CONFLICT` não toca em `is_active`).
- **Incluir um alimento:** `INSERT` em `foods` com `scanner_key`, `source`, `external_id`
  = número do alimento na TACO (obrigatório) e, no comentário da linha, o código IBGE
  da POF 2008–2009 da medida caseira (obrigatório). Nunca preencher valores de memória.
  Sem medida confiável, `serving_label` e `serving_size_g` ficam NULL.
- **Cache:** a chave inclui um `fingerprint` do conteúdo da tabela; editar, incluir ou
  desativar uma linha renova o cache sozinho (em até 10 min). Mudar o texto da seção
  do prompt (`referencePromptSection`) **não** altera o fingerprint: é preciso subir
  `SCANNER_ANALYSIS_VERSION_V4` em `scanner.prompt.ts`.
- **Tamanho:** as chaves entram como `enum` do Structured Outputs. Se a tabela crescer
  muito (centenas de linhas), conferir os limites do provedor para enum e o aumento
  de tokens do prompt antes de publicar.
- **Medição:** `docs/qa/scanner-porcao/resultado-plano-3.md` (avaliador com
  `SCANNER_EVAL_REFERENCE`, só para avaliação; não é variável de runtime).

## Migrações desta camada

`017_diet_jobs_step_lock.sql` (obrigatória antes do deploy), `018_scan_cache.sql`,
`019_ai_usage_context.sql`, `036_meal_items_ai_estimate.sql` (peso e kcal originais
do scanner; ver "Qualidade visual do scanner"), `037_foods_scanner_reference.sql`
(tabela de referência; ver "Tabela de referência do scanner", opcional: sem ela o
scanner segue como no Plano 2).

## Canário de troca de modelo

O GPT-6.1 Sol usa o ID `openai/gpt-6.1-sol` na OpenRouter. O chat mantém
`reasoning_effort: low` também no retry: esse modelo não aceita `minimal`.
A integração depende da interface normalizada de tools da OpenRouter; a API
OpenAI direta tem requisitos diferentes. Verificar o canário antes de promover.

`backend/scripts/smoke-openrouter-model.mjs` faz três chamadas reais com dados
fictícios: chat com contexto/tools do app, tool forçada (sem executá-la) e scanner
com o ícone público do aplicativo. Usa banco fake, sem consultar/gravar dados.
Executar depois do build do backend, com ambiente carregado e `AI_MODEL_SMOKE=1`.
A flag de build da Vercel ativa esse canário e barra o deploy se falhar. Sem a flag,
nenhuma chamada extra é feita no build. O script exige o modelo alvo nas variáveis
`OPENAI_MODEL` e `OPENAI_VISION_MODEL`.
