# Spec de precisão de porção do scanner

- **Data** · 09/12/2026
- **Base revisada** · `origin/main` em `b2d62d3`
- **Antecede** · [Qualidade visual (03/12)](2026-12-03-scanner-qualidade-visual.md)
- **Planos** · [1 Medição](../plans/2026-12-09-scanner-porcao-1-medicao.md) · [2 Estimativa de peso](../plans/2026-12-09-scanner-porcao-2-estimativa-peso.md) · [3 Nutrição pela tabela](../plans/2026-12-09-scanner-porcao-3-nutricao-tabela.md) · [4 Ajuste de porção no app](../plans/2026-12-09-scanner-porcao-4-ajuste-porcao-app.md)

## Problema

Usuários relatam que o scanner erra o peso do prato em gramas e, por consequência, as calorias. O relato não foi medido em produção. Os logs da Vercel (plano Hobby) guardam cerca de 30 minutos e não registram o resultado da análise.

O código explica parte do erro:

- O prompt pede `weightGrams`, mas não dá referência de escala (prato, talher, mão) nem um caminho de volume → gramas. [Prompt](../../../backend/src/modules/scanner/scanner.prompt.ts)
- Calorias e macros também são estimadas pelo modelo. Erro de porção e erro nutricional se somam.
- A análise roda com `reasoning_effort: 'low'` e `max_tokens: 4000`, que são compartilhados com os tokens de raciocínio. [Serviço](../../../backend/src/modules/scanner/scanner.service.ts)
- O item salvo não guarda o peso e as kcal originais da IA. Hoje não dá para saber quanto o usuário corrige. Uma comparação aproximada (`scan_cache` × `meal_items` por nome, confiança e horário) existe, mas subestima: depende da migração 025 e exclui itens em que o usuário trocou o alimento ou digitou kcal, porque esses saem como `manual`. [Store do scanner](../../../app/src/features/scanner/store.ts)
- O avaliador `scanner-vision-eval` só compara `detail` low × high e mede o peso em gramas absolutas, sem referência de kcal. [Avaliador](../../../backend/scripts/scanner-vision-eval.ts)

## Objetivo

Reduzir o erro de peso e de calorias por item, medido em um conjunto de pratos pesados em balança, e passar a medir em produção quanto o usuário corrige. Cada mudança de estimativa só entra como padrão com um número de antes e depois.

## Comportamento

### 1. Medição (antes de tudo)

1. Todo item vindo do scanner grava o peso e as kcal originais da análise em `meal_items.ai_weight_grams` e `meal_items.ai_calories`, inclusive quando o usuário editou valores ou trocou o alimento. Esses itens ficam com `source = 'ai_vision'`. A dúvida para o coach (`scan`) continua com a regra atual.
2. Editar a refeição no diário (PATCH) preserva os dois campos. Eles descrevem a análise, não a revisão.
3. Sem as colunas (migração manual ainda não aplicada), o registro é gravado como antes.
4. O avaliador aceita kcal de referência por item e reporta erro relativo de peso e de kcal (média do erro absoluto percentual). Ele roda uma ou mais variantes por foto e usa o grupo `holdout` como conjunto de aceite.
5. Existe um protocolo para montar o conjunto de pratos pesados, guardado fora do repositório.

### 2. Estimativa de peso

1. Prompt v4: o modelo localiza uma referência de escala (prato, talher, copo, embalagem, mão), estima o volume de cada item contra ela e converte em gramas pela densidade típica do alimento preparado. Sem referência visível, reduz `confidence`.
2. O modelo declara a referência usada em `scaleReference`. O campo fica no backend para avaliação e não muda o contrato com o app.
3. O esforço de raciocínio vira configuração (`OPENAI_VISION_REASONING_EFFORT`), com teto de tokens próprio por nível.
4. `OPENAI_VISION_PROMPT=v3` volta ao prompt e às chaves de cache anteriores.

### 3. Nutrição pela tabela

1. Uma tabela de referência de alimentos preparados comuns, com valores por 100 g transcritos da TACO (4ª ed., NEPA/UNICAMP) e medida caseira transcrita da Tabela de Medidas Referidas do IBGE (POF 2008–2009), é carregada da tabela `foods`.
2. O modelo escolhe, por item, uma chave da tabela (`referenceKey`) quando alimento e preparo batem, ou `null`. Com chave, calorias, macros e fibra saem da tabela × peso. Sem chave, ficam os valores do modelo.
3. A resposta ganha os campos opcionais `nutritionSource` (`table` | `ai`) e `householdMeasure` (`{ label, grams }`). Builds antigos ignoram esses campos.
4. Sem a migração de dados aplicada, o scanner funciona como no item 2.

### 4. Ajuste de porção no app

1. A revisão do item mostra um ajuste rápido de porção. Com `householdMeasure`, é um seletor em medidas ("2 colheres de servir · 90 g"), em passos de meia medida. Sem ela, são atalhos relativos ao peso da análise: ½, ¾, 1, 1¼, 1½, 2.
2. Ajustar a porção escala calorias e macros pela regra existente (`scaleScanPortion`) e não marca o item como revisado.
3. A tela de captura mostra uma dica: foto de cima, prato inteiro, com um talher ao lado.
4. Tudo vai por OTA, sem build de loja.

## Restrições

- Migrações são aplicadas à mão no SQL Editor e podem chegar depois do deploy. A próxima é `036`. O código detecta colunas e segue como antes quando elas faltam (padrão de `meal-scan-columns.ts`).
- Mudança de prompt ou de contrato muda `SCANNER_ANALYSIS_VERSION`. Cada configuração revertível mantém sua chave de cache.
- O Structured Outputs exige todos os campos. O schema de leitura continua tolerante a fallbacks do OpenRouter.
- Campos novos na resposta são aditivos e opcionais: builds de loja antigos continuam chamando o backend novo.
- A cobrança continua em 15 unidades por foto. O custo real é lido do `costUsd` do avaliador.
- Nenhuma foto de usuário é guardada. O conjunto pesado fica fora do repositório.
- Os valores nutricionais e as medidas caseiras vêm da fonte citada linha a linha (`external_id`), nunca de memória ou do modelo.
- Tempo: o app espera 75 s pelo scanner e a função da Vercel tem 300 s. O SDK da OpenAI usa o padrão (10 min, 2 retries).

## Verificação e aceite

- Testes locais de cada plano (vitest no backend, jest no app).
- O avaliador roda no `holdout` com a configuração atual e com a candidata. O resultado vai para `docs/qa/scanner-porcao/`.
- Em produção, a consulta de correção (`ai_weight_grams` × `quantity_g`) é acompanhada por 14 dias antes e depois de cada troca de padrão, junto com 422, 502, p95 e tokens.

## Decisões em aberto (propostas)

| Decisão | Proposta |
|---|---|
| Tamanho do conjunto pesado | 40 pratos (28 `development`, 12 `holdout`), com PF, lanche, café da manhã, massa e fruta |
| Aceite do plano 2 | No `holdout`: erro relativo de peso cai ≥ 20% sobre a base; erro técnico ≤ 2%; p95 ≤ 25 s |
| Aceite do plano 3 | Erro relativo de kcal cai ≥ 20% sobre o plano 2, sem piorar omissões |
| Raciocínio padrão | `medium` se passar no aceite; senão `low` com prompt v4 |
| Custo por foto | Aceitar até 2× o custo atual por análise se o aceite passar |
