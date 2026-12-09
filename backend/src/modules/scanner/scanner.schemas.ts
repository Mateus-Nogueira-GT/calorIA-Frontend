import { z } from 'zod'
import { creditReceiptSchema } from '../credits/credits.schemas.js'

// ─── Requests ─────────────────────────────────────────────────────────────────

export const analyzePhotoBodySchema = z.object({
  /** Imagem em data URL base64 (ex: "data:image/jpeg;base64,...."). */
  image: z
    .string()
    .startsWith('data:image/', 'Imagem deve ser um data URL base64')
    .max(8_000_000, 'Imagem muito grande — reduza a resolução antes de enviar'),
})

// ─── Responses (contrato com o frontend) ───────────────────────────────────────

export const scanAlternativeSchema = z.object({
  name: z.string(),
  calories: z.number().finite(),
  protein: z.number().finite(),
  carbs: z.number().finite(),
  fat: z.number().finite(),
  fiber: z.number().finite().nullable(),
})

export const scanItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  calories: z.number().finite(),
  protein: z.number().finite(),
  carbs: z.number().finite(),
  fat: z.number().finite(),
  /** Peso estimado da quantidade visível, em gramas. Opcional para resultados legados. */
  weightGrams: z.number().finite().min(0.1).max(100_000).nullable().optional(),
  /** Fibra (g). null = sem dado (resultado em cache anterior à fibra). */
  fiber: z.number().finite().nullable(),
  /** Confiança da IA na estimativa, entre 0 e 1. */
  confidence: z.number().finite().min(0).max(1),
  /** OP3: confiança < 0.5 — o app pede para conferir os valores. */
  uncertain: z.boolean(),
  /**
   * 05/11 (S1): outros alimentos que o item pode ser, com os valores para o
   * MESMO peso. Vazio quando a IA tem certeza; ausente em resultados antigos.
   */
  alternatives: z.array(scanAlternativeSchema).max(2).optional(),
  /**
   * Plano 3: 'table' = calorias, macros e fibra da tabela de referência (TACO)
   * × peso; 'ai' = valores do modelo. Ausente quando a tabela não está em uso.
   */
  nutritionSource: z.enum(['table', 'ai']).optional(),
  /** Medida caseira do alimento da tabela (IBGE). Ausente sem tabela ou sem medida. */
  householdMeasure: z.object({ label: z.string(), grams: z.number().positive() }).optional(),
})

// Alimentos distinguíveis têm itens próprios; preparação misturada pode ser um item.
export const scanResponseSchema = z.object({
  credit_receipt: creditReceiptSchema.optional(),
  items: z.array(scanItemSchema),
})

export const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
})

// ─── Structured output da OpenAI Vision ─────────────────────────────────────────
// Structured Outputs exige todos os campos obrigatórios.

export const visionAlternativeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  calories: z.number().finite(),
  protein: z.number().finite(),
  carbs: z.number().finite(),
  fat: z.number().finite(),
  fiber: z.number().finite(),
})

export const visionItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  weightGrams: z.number().finite().min(0.1).max(100_000),
  calories: z.number().finite(),
  protein: z.number().finite(),
  carbs: z.number().finite(),
  fat: z.number().finite(),
  fiber: z.number().finite(),
  confidence: z.number().finite(),
  alternatives: z.array(visionAlternativeSchema).max(2),
})

export const visionAnalysisSchema = z.object({
  is_food: z.boolean(),
  items: z.array(visionItemSchema).max(20),
})

/**
 * C8 (pente fino 25/11): alternativa é sugestão. Uma inválida (nome vazio,
 * valor que não é número) é descartada e as que sobram são cortadas em 2, em
 * vez de derrubar a análise inteira. Ausente ou fora de lista = sem alternativas.
 */
const readAlternativesSchema = z.unknown().transform((list) =>
  (Array.isArray(list) ? list : [])
    .flatMap((alt) => {
      const parsed = visionAlternativeSchema.safeParse(alt)
      return parsed.success ? [parsed.data] : []
    })
    .slice(0, 2),
)

/**
 * Leitura da resposta: igual ao schema enviado ao modelo, mas tolera a falta de
 * `alternatives` (o Structured Outputs exige o campo; um fallback do OpenRouter
 * pode não mandar) e alternativas fora do formato.
 */
export const visionAnalysisReadSchema = z.object({
  is_food: z.boolean(),
  items: z.array(visionItemSchema.extend({ alternatives: readAlternativesSchema })).max(20),
})

const scaleReferenceValues = [
  'prato',
  'talher',
  'copo',
  'embalagem',
  'mao',
  'recipiente',
  'nenhuma',
] as const

/** v4: referência de escala usada na estimativa de peso. Interna, nunca sai na API nem no cache. */
export const visionAnalysisSchemaV4 = z.object({
  // Primeiro: o Structured Outputs gera na ordem do schema, então a referência vem antes dos pesos.
  scaleReference: z.enum(scaleReferenceValues),
  ...visionAnalysisSchema.shape,
})

/** Campo interno: ausente (fallback do OpenRouter) ou fora da lista vira 'nenhuma', sem derrubar a análise. */
export const visionAnalysisReadSchemaV4 = visionAnalysisReadSchema.extend({
  scaleReference: z.enum(scaleReferenceValues).catch('nenhuma'),
})

/**
 * Plano 3: o item v4 ganha `referenceKey`, a chave da tabela de referência
 * (ou null). Logo depois do nome: o modelo decide a identidade antes do peso.
 */
export function buildVisionAnalysisSchemaWithReference(keys: [string, ...string[]]) {
  const { name, ...rest } = visionItemSchema.shape
  const item = z.object({ name, referenceKey: z.enum(keys).nullable(), ...rest })
  return visionAnalysisSchemaV4.extend({ items: z.array(item).max(20) })
}

/**
 * Leitura com referência: `referenceKey` ausente (fallback) ou fora do formato
 * vira null. Chave desconhecida passa como texto e o serviço a ignora.
 */
export const visionAnalysisReadSchemaWithReference = visionAnalysisReadSchemaV4.extend({
  items: z
    .array(
      visionItemSchema.extend({
        alternatives: readAlternativesSchema,
        referenceKey: z.string().nullable().catch(null),
      }),
    )
    .max(20),
})

// ─── Types ────────────────────────────────────────────────────────────────────

export type AnalyzePhotoBody = z.infer<typeof analyzePhotoBodySchema>
export type ScanItem = z.infer<typeof scanItemSchema>
export type ScanResponse = z.infer<typeof scanResponseSchema>
export type VisionAnalysis = z.infer<typeof visionAnalysisReadSchema>
export type ScanAlternative = z.infer<typeof scanAlternativeSchema>
