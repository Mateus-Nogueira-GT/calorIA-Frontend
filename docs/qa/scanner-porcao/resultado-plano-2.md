# Resultado do plano 2: prompt v4 e raciocínio

## Propósito

Comparar `v3-low` (produção), `v4-low` e `v4-medium` no erro de peso das porções, sobre o grupo `holdout` do protocolo de pratos pesados.

## Comando

```
AI_MODEL_SMOKE=1 SCANNER_EVAL_VARIANTS=v3-low,v4-low,v4-medium npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <fotos×3>
```

## Resultados (`holdout`)

| Métrica | v3-low | v4-low | v4-medium |
| --- | --- | --- | --- |
| erro % médio de peso | não medido | não medido | não medido |
| erro % médio de kcal | não medido | não medido | não medido |
| omissões | não medido | não medido | não medido |
| erros técnicos | não medido | não medido | não medido |
| p50 | não medido | não medido | não medido |
| p95 | não medido | não medido | não medido |
| custo médio | não medido | não medido | não medido |

## Critérios de aceite (spec)

- Ganho de pelo menos 20% no erro de peso sobre `v3-low`.
- Erro técnico de no máximo 2%.
- p95 de no máximo 25 s.

## Recomendação

Não executado: a rodada de aceite (passo 4) depende do conjunto de pratos pesados e de autorização de custo. Padrão mantido: OPENAI_VISION_PROMPT=v3, OPENAI_VISION_REASONING_EFFORT=low.

O runner usa timeout de cliente de 50 s, sem novas tentativas; timeout conta como erro técnico, então observe isso no `v4-medium`.

A troca é feita nas variáveis de ambiente da Vercel e inicia cache frio para a nova combinação (a chave de cache inclui prompt, detalhe e esforço).
