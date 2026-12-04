# Plano de melhoria da qualidade visual do scanner

- **Spec** · [2026-12-03-scanner-qualidade-visual.md](../specs/2026-12-03-scanner-qualidade-visual.md)
- **Base de referência** · `6c9d942`
- **Status** · Mudança implementada localmente. Prévia com provedor e publicação pendentes.

## 1. Melhorar as próximas análises

- [x] Em `backend/src/shared/env.ts`, definir `OPENAI_VISION_DETAIL` com padrão `high` e permitir `low` como retorno operacional. Documentar em `backend/.env.example` e `docs/operacao-ia.md`.
- [x] Em `scanner.service.ts`, usar esse nível na chamada ao modelo. Separar a chave do cache em `high`, inclusive para respostas `NOT_FOOD`, e manter as chaves antigas para o modo `low`.
- [x] Em `scanner.service.test.ts`, comprovar que as chaves antigas de rejeição permitem uma nova análise em `high`, que a gravação usa a chave da nova análise e que voltar a `low` reutiliza o cache anterior.
- [x] Restringir o log de falha à etapa e ao status HTTP. Cobrir erros do provedor e de validação da resposta, sem gravar a imagem ou o erro bruto.
- [x] Validar a revisão de alternativas e as ações de nova foto ou nova tentativa com as suítes existentes do app e os testes do fluxo de análise.

## 2. Validar e publicar

- [x] Validar backend e app localmente. Passaram 852 testes do backend e 99 testes focados do app, além dos typechecks, do build do backend e do Biome nos arquivos de backend alterados. A suíte do backend pulou 218 testes.
- [ ] Em preview, confirmar que o provedor aceita o contrato com `high` na análise de uma imagem de controle. Exercitar sucesso e falha nos fluxos de conta e convidado. Conferir o recibo e o replay da mesma operação.
- [ ] Após a publicação, comparar a taxa de 422 e 502, p95 de latência e uso de tokens com a linha de base. Se for preciso reverter, configurar `OPENAI_VISION_DETAIL=low` no ambiente e validar que a versão ativa envia `low`.

```sh
# backend/
npm test -- scripts/scanner-vision-eval.test.ts src/modules/scanner src/modules/credits src/shared/ai-usage.test.ts
npm run typecheck
npm run build

# app/
npm test -- --runInBand src/features/scanner src/shared/services/image-picker.service.test.ts src/shared/services/operation-requests.test.ts
npm run type-check
```

## 3. Medir o ganho quando houver fotos novas

- [x] Implementar o avaliador opt-in. A suíte simula respostas estruturadas e valida, pelo SDK real contra um servidor HTTP local, que apenas o detalhe muda entre as chamadas.
- [ ] Quando houver fotos novas da equipe ou exemplos autorizados, registrar itens visíveis, sinônimos e pesos de referência quando conhecidos. Incluir casos com componentes pequenos, pratos misturados, alimentos parecidos e controles sem comida. Separar uma parte da amostra para verificar mudanças futuras.
- [ ] Rodar a comparação pareada `low` × `high`, com mesmas imagens, prompt e política de roteamento. Registrar omissões, trocas, rejeições, erros técnicos, latência e custo. A avaliação mede o efeito da mudança e orienta ajustes futuros.

### Executar a avaliação

O [avaliador](../../../backend/scripts/run-scanner-vision-eval.ts) usa o serviço real do scanner com o banco em memória e duas chamadas por foto. O manifesto privado recebe entradas como esta, com caminhos relativos ao próprio manifesto e imagens no formato que o app enviou (JPEG, PNG ou WebP).

```json
[
  {
    "id": "pf-01",
    "file": "pf-01.jpg",
    "group": "development",
    "category": "pf",
    "expected": [{"names": ["Feijão", "Feijão carioca"], "weightGrams": 100}]
  },
  {
    "id": "controle-01",
    "file": "controle-01.png",
    "group": "holdout",
    "category": "sem-comida",
    "expected": []
  }
]
```

O peso é opcional. Rotule uma entrada por item visível, com os sinônimos previamente aceitos. Separe ao menos exemplos de comida e de controle nos dois grupos do conjunto real. A partir de `backend/`, com ambiente de avaliação já configurado e lote autorizado:

```sh
umask 077
AI_MODEL_SMOKE=1 npx tsx scripts/run-scanner-vision-eval.ts /caminho/privado/manifesto.json 60 \
  > /caminho/privado/resultado.json
```

O último argumento limita as chamadas. Com 30 fotos, a comparação faz até 60 chamadas para `POST /api/v1/chat/completions` no OpenRouter, com os retries do SDK desligados. O relatório agrupa as métricas por grupo e categoria. A coluna adaptativa é simulada com as respostas pareadas e a soma dos tempos das chamadas correspondentes. As omissões e trocas usam correspondência por nomes rotulados. Revisar manualmente os casos discordantes, pois um sinônimo ausente do manifesto pode contar como erro. O custo vem de `usage.cost` quando disponível, com cobertura indicada no relatório.
