# Resultado do plano 3: tabela de referência TACO

## Propósito

Medir, no `holdout` do protocolo de pratos pesados, o efeito de calcular os nutrientes pela tabela de referência (50 alimentos preparados da TACO, migration 037) em vez de aceitar os valores estimados pelo modelo. Duas rodadas com a mesma configuração: sem e com `SCANNER_EVAL_REFERENCE`.

## Preparação

1. Exporte a tabela do Supabase (SQL Editor, com a 037 aplicada) e salve o resultado como JSON:

```sql
SELECT json_agg(t) FROM (
  SELECT scanner_key, name, calories, protein_g, carbs_g, fat_g, fiber_g, serving_label, serving_size_g
  FROM foods
  WHERE scanner_key IS NOT NULL AND is_active
  ORDER BY scanner_key
) t;
```

No SQL Editor o resultado é uma única célula: copie o valor da célula (o array JSON puro) para o arquivo. O download do JSON completo embrulha tudo como `[{"json_agg":[...]}]`, formato que o avaliador rejeita.

O arquivo é um array de linhas exatamente como o `SELECT` do scanner devolve (números ou strings numéricas). O runner valida o formato com zod antes de qualquer chamada e aborta sem gastar cota se algo estiver errado.

2. A referência só vale com o prompt v4: exporte `OPENAI_VISION_PROMPT=v4` no ambiente do runner. Com outro valor o avaliador aborta, porque a produção não usaria a tabela.

## Comandos

Variantes de configuração no prompt v3 (por exemplo `v3-low`) nunca usam a tabela, mesmo com `SCANNER_EVAL_REFERENCE` definido: são a linha de base sem tabela.

Use `v4-low` ou a configuração vencedora do plano 2 em `SCANNER_EVAL_VARIANTS`. Cada rodada custa `fotos × 1` chamadas.

```
# Rodada 1: sem a tabela (equivale ao plano 2)
OPENAI_VISION_PROMPT=v4 AI_MODEL_SMOKE=1 SCANNER_EVAL_VARIANTS=v4-low SCANNER_EVAL_GROUP=development npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <fotos×1>

# Rodada 2: com a tabela
OPENAI_VISION_PROMPT=v4 AI_MODEL_SMOKE=1 SCANNER_EVAL_REFERENCE=<tabela.json> SCANNER_EVAL_VARIANTS=v4-low SCANNER_EVAL_GROUP=development npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <fotos×1>
```

Itere com `SCANNER_EVAL_GROUP=development`. Ao fim, rode as duas rodadas uma única vez com `SCANNER_EVAL_GROUP=holdout` e registre os números abaixo.

A saída traz, por tentativa e no `summary`, `tableItems` (itens com `nutritionSource: 'table'`) e `tableItemFraction` (essa contagem sobre os itens previstos). Sem `SCANNER_EVAL_REFERENCE` ambos ficam em 0.

## Resultados (`holdout`)

| Métrica | sem tabela | com tabela |
| --- | --- | --- |
| erro % médio de kcal | não medido | não medido |
| erro % médio de peso | não medido | não medido |
| omissões | não medido | não medido |
| erros técnicos | não medido | não medido |
| fração de itens `table` | não medido | não medido |
| p95 | não medido | não medido |
| custo médio | não medido | não medido |

## Recomendação

Não executado: depende do conjunto de pratos pesados e de autorização de custo (chamadas reais à OpenRouter). Nada foi medido; os critérios de aceite do plano 2 continuam valendo para o peso. O erro de peso não deve mudar com a tabela: o ganho esperado é no erro de kcal e na fração de itens com valores da TACO.

**Trava de ativação:** não definir `OPENAI_VISION_PROMPT=v4` junto com a 037 em produção até a rodada `holdout` acima passar no aceite da spec (erro relativo de kcal ao menos 20% menor que o plano 2, sem piora nas omissões).

Para ativar em produção: aplicar a 037 e usar `OPENAI_VISION_PROMPT=v4` (ver "Tabela de referência do scanner" em `docs/operacao-ia.md`). Sem a 037, o scanner se comporta como no plano 2.
