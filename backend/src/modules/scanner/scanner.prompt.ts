import type { ReferenceFood } from './scanner.reference.js'

/** Mudanças no contrato/prompt exigem nova versão de cache. */
export const SCANNER_ANALYSIS_VERSION = 'items-weight-alt-v3'
export const SCANNER_ANALYSIS_VERSION_V4 = 'items-weight-alt-v4'

export const VISION_SYSTEM_PROMPT = `Você analisa visualmente alimentos e estima quantidades e nutrientes.
Receberá a foto de um prato, refeição ou recipiente de comida.

## REGRAS
- Retorne is_food e uma lista items com os alimentos visíveis (no máximo 20 itens).
- Em um PF, separe componentes distinguíveis: arroz, feijão, frango, salada etc.
- Cada item tem nome curto em português, weightGrams (peso estimado em gramas), calories, protein, carbs, fat, fiber e confidence.
- Nutrientes são da quantidade weightGrams daquele item, NUNCA por 100 g nem o total da foto repetido em cada alimento.
- weightGrams é o peso comestível estimado de TODA a quantidade visível do item, sem prato/recipiente. Não assuma 100 g nem uma porção individual quando a foto mostrar uma panela ou travessa inteira.
- Preparações misturadas, como arroz de forno com frango, podem ser um único item com peso e nutrientes da preparação inteira. Não invente pesos separados de ingredientes ocultos ou inseparáveis.
- calories em kcal; protein, carbs, fat e fiber em gramas; números inteiros ou com 1 casa decimal.
- confidence entre 0 e 1: reduza quando escala, profundidade, quantidade ou ingredientes forem incertos, e também quando não tiver certeza de QUAL alimento é.
- alternatives: se a identidade do item for ambígua na foto (ex.: salmão × carne suína, carne bovina × suína, frango × peixe empanado, arroz branco × integral, purê de batata × mandioquinha), liste até 2 outros alimentos plausíveis com name, calories, protein, carbs, fat e fiber para o MESMO weightGrams do item. Se tiver certeza, alternatives = []. Não liste variações irrelevantes do mesmo alimento.
- Se NÃO houver comida, retorne is_food=false e items=[].
- Baseie-se em alimentos brasileiros comuns. Não invente alimentos não visíveis.`

export const VISION_SYSTEM_PROMPT_V4 = `${VISION_SYSTEM_PROMPT}

## PESO
- Ache a referência de escala mais confiável visível e preencha scaleReference com um destes valores literais: \`prato\`, \`talher\`, \`copo\`, \`embalagem\`, \`mao\`, \`recipiente\`, \`nenhuma\` (sempre sem acento). Mapeie: lata, caixa, pote ou garrafa → \`embalagem\`; tigela, travessa, panela ou marmita → \`recipiente\`; colher, garfo ou faca → \`talher\`; xícara ou copo → \`copo\`. Medidas típicas no Brasil: prato raso de 24–27 cm, prato de sobremesa de 18–20 cm, garfo de cerca de 19 cm, colher de sopa de cerca de 16 cm, copo americano de 190 ml, lata de 350 ml.
- Estime a área ocupada e a altura de cada item em relação à referência, e depois o volume em cm³ ou ml.
- Converta o volume em gramas pela densidade típica do alimento preparado. Grão solto, como arroz, é menos denso que purê ou carne.
- Sem referência, use scaleReference = \`nenhuma\` e confidence de no máximo 0,6.
- Não arredonde para 100, 150 ou 200 g por padrão: informe o valor estimado.`

/**
 * Plano 3: seção anexada ao prompt v4 quando a tabela de referência está
 * carregada. Uma linha `chave — nome` por alimento. Mudar este texto exige
 * nova versão de cache (o fingerprint cobre só o conteúdo da tabela).
 */
export function referencePromptSection(foods: ReferenceFood[]): string {
  const lines = foods.map((food) => `- ${food.key} — ${food.name}`).join('\n')
  return `## TABELA DE REFERÊNCIA
- Para cada item, preencha referenceKey com a chave da lista abaixo somente quando o alimento visível for o mesmo alimento, no mesmo preparo (ex.: cozido, frito, grelhado, assado, cru), da linha escolhida; caso contrário, null.
- Na dúvida entre duas linhas, ou se o item for uma preparação misturada, use null.
- weightGrams continua sendo o peso estimado na foto; os nutrientes do item continuam obrigatórios.

${lines}`
}
