# Spec de qualidade visual do scanner de refeições

- **Data** · 03/12/2026
- **Base revisada** · `origin/main` em `6c9d942`
- **Decisão** · Melhorar as próximas análises sem depender da recuperação de fotos antigas.

## Problema e objetivo

Usuários relatam alimentos omitidos ou confundidos e fotos de refeição que o scanner rejeita. O banco guarda o resultado da análise e o hash da entrada. Essa informação permite rever o resultado, mas não recuperar a foto para reproduzir o caso. A causa de cada relato e o ganho de precisão da mudança ainda não foram medidos. [Cache do scanner](../../../backend/supabase/migrations/018_scan_cache.sql) · [Validação anterior](../../qa/primeiro-acesso-scanner-2026-10-22/validacao.md#limites-e-aceite-em-dispositivo)

A captura nativa limita largura e altura a 1.024 px com qualidade 0,8. O backend pedia `detail: low` ao modelo configurado em `OPENAI_VISION_MODEL`. A mudança solicita mais detalhe já na primeira análise. A documentação da OpenAI descreve `high` como opção para compreensão visual com mais fidelidade. O efeito dessa opção ainda precisa ser verificado no fluxo real via OpenRouter. [Captura nativa](../../../app/src/shared/services/image-picker.service.ts) · [Documentação de visão da OpenAI](https://developers.openai.com/api/docs/guides/images-vision?api-mode=chat)

## Comportamento

1. Usar `detail: high` por padrão em toda nova análise de scanner, inclusive para convidados. Cada análise que precisa consultar o provedor faz uma chamada pelo scanner. O modelo padrão continua sendo `openai/gpt-6.1-sol`.
2. Usar uma chave de cache específica para `high`, para que resultados e rejeições da análise anterior em `low` não mascarem o efeito de uma nova análise. Aceitar `OPENAI_VISION_DETAIL=low` para voltar ao fluxo anterior e às chaves antigas. Replays de uma operação de créditos já consolidada continuam devolvendo seu recibo e resultado.
3. Manter o fluxo atual de captura, os contratos de conta e convidado, a cobrança e o armazenamento. A revisão no app mostra opções de alimento quando há ambiguidade. Uma rejeição visual orienta escolher outra foto. Uma falha técnica permite tentar novamente, seguindo a idempotência existente.
4. Registrar falhas pela etapa e pelo status HTTP do provedor quando disponível. Os logs de falha da análise excluem o erro bruto, a imagem e os cabeçalhos.

## Verificação

- Validar localmente o valor padrão, a configuração de retorno a `low`, o isolamento das chaves de cache, os retornos de sucesso e de falha e o contrato enviado ao SDK. Conferir uma chamada por análise sem cache para as rotas do scanner.
- Conferir em preview que a configuração de produção esperada é `high`, que o provedor aceita a requisição e que um erro técnico não aumenta a cobrança. Um controle sem comida pode validar o contrato com o provedor.
- Acompanhar incidência de 422 e 502, p95 de latência e uso de tokens após a publicação. Esses números medem operação, enquanto a precisão depende de fotos rotuladas. Quando houver fotos novas da equipe ou exemplos autorizados, usar o avaliador pareado para medir omissões, trocas e rejeições. O peso só entra na comparação quando houver uma referência medida.
