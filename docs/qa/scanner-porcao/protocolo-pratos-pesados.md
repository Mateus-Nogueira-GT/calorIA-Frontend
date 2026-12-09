# Protocolo do conjunto de pratos pesados

Mede o erro de porção (peso e kcal) do scanner contra pratos pesados em balança.
Avaliador: `backend/scripts/scanner-vision-eval.ts`. Spec: [scanner-precisao-porcao](../../superpowers/specs/2026-12-09-scanner-precisao-porcao.md).

## Regras

- Fotos e manifesto ficam fora do repositório (ex.: `~/scanner-porcao/`). Nada disso é commitado.
- Só fotos feitas para este fim. Nenhuma foto de usuário.
- 40 pratos: 28 `development` e 12 `holdout`. O `holdout` só entra na medição final.
- Cobertura: PF, lanche, café da manhã, massa, fruta e porção de panela. Misture porções pequenas, médias e grandes.

## Pesagem

1. Balança de cozinha com resolução de 1 g. Tare antes de cada componente.
2. Pese cada componente separado, sem o prato. Anote o peso em gramas.
3. Monte o prato só depois de pesar tudo.
4. kcal de referência: tabela TACO pelo peso medido (TACO, 4ª ed., NEPA/UNICAMP, 2011). Para preparações fora da TACO, use o alimento mais próximo e anote qual.
5. Anote peso cozido ou cru conforme a linha da TACO usada.

## Fotos

- Foto 1: de cima, prato inteiro, boa luz. É a foto avaliada.
- Foto 2: ângulo de 45°, mesmo prato. Serve de conferência visual e não entra no manifesto padrão.
- Formatos aceitos: `.jpg`, `.jpeg`, `.png`, `.webp`.

## Manifesto

JSON fora do repositório. As fotos ficam na mesma pasta ou em subpastas (`file` é relativo ao manifesto).
Cada linha tem exatamente os campos abaixo. Campos extras são rejeitados.

```json
[
  {
    "id": "pf_001",
    "file": "pf_001_topo.jpg",
    "group": "development",
    "category": "pf",
    "expected": [
      { "names": ["arroz", "arroz branco"], "weightGrams": 150, "calories": 192 },
      { "names": ["feijão", "feijao"], "weightGrams": 100, "calories": 76 },
      { "names": ["frango grelhado", "peito de frango"], "weightGrams": 120, "calories": 190 }
    ]
  }
]
```

- `id`: único, só letras, números, `_` e `-`, até 64 caracteres.
- `group`: `development` ou `holdout`.
- `category`: `pf`, `lanche`, `cafe`, `massa`, `fruta` ou `panela` (mesmas regras de caracteres do `id`).
- `expected[].names`: nomes aceitos para o componente.
- `expected[].weightGrams`: peso medido. `expected[].calories`: kcal da TACO por esse peso. Ambos opcionais, positivos.
- Sem `weightGrams`/`calories` o resumo não calcula o erro daquele item.

## Execução

No diretório `backend/`, com OpenRouter configurado no ambiente:

```bash
# Iteração: só o grupo development (o holdout não é lido nem conta no limite)
AI_MODEL_SMOKE=1 SCANNER_EVAL_GROUP=development SCANNER_EVAL_VARIANTS=high npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <máx>

# Ao fim, uma única vez: o holdout
AI_MODEL_SMOKE=1 SCANNER_EVAL_GROUP=holdout SCANNER_EVAL_VARIANTS=high npx tsx scripts/run-scanner-vision-eval.ts <manifesto> <máx>
```

- `<máx>` é o limite explícito de chamadas. Chamadas = fotos × variantes. Com 40 fotos e `high`: 40. Com `low,high` (padrão): 80.
- `SCANNER_EVAL_VARIANTS` aceita `low`, `high` (detalhe da imagem), `v3-low`, `v4-low` e `v4-medium` (prompt + raciocínio, detalhe conforme a configuração), em lista separada por vírgula (padrão `low,high`).
- A saída traz `summary` por variante e por grupo (`development`/`holdout`), com `weightMeanAbsolutePercentError` e `caloriesMeanAbsolutePercentError`.
- `SCANNER_EVAL_GROUP` aceita `development` ou `holdout`; ausente = todos os casos. Valor desconhecido aborta antes de qualquer chamada. O filtro vale antes do limite `<máx>`.
- Itere só com `SCANNER_EVAL_GROUP=development`. Rode o `holdout` uma vez, ao fim.
