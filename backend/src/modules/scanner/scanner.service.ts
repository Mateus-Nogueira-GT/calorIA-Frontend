import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { APIError, LengthFinishReasonError } from 'openai/error.js'
import { zodResponseFormat } from 'openai/helpers/zod.js'
import { z } from 'zod'
import { buildModelsField, checkDailyQuota, logAiUsage } from '../../shared/ai-usage.js'
import { assertAiTariffConfigured } from '../../shared/credit-ai-policy.js'
import { env } from '../../shared/env.js'
import { AppError } from '../../shared/errors.js'
import { VISION_MAX_KCAL, sanitizeVisionResult } from '../../shared/guardrails/index.js'
import { runCreditOperation } from '../credits/credits.service.js'
import { isImplausibleMeal } from '../food-log/food-log.schemas.js'
import {
  type ScanAlternative,
  type ScanResponse,
  type VisionAnalysis,
  scanItemSchema,
  visionAnalysisReadSchema,
  visionAnalysisReadSchemaV4,
  visionAnalysisSchema,
  visionAnalysisSchemaV4,
  visionItemSchema,
} from './scanner.schemas.js'

import {
  SCANNER_ANALYSIS_VERSION,
  SCANNER_ANALYSIS_VERSION_V4,
  VISION_SYSTEM_PROMPT,
  VISION_SYSTEM_PROMPT_V4,
} from './scanner.prompt.js'

const cacheSchema = z.discriminatedUnion('notFood', [
  z.object({ version: z.literal(2), notFood: z.literal(true) }),
  z.object({
    version: z.literal(2),
    notFood: z.literal(false),
    items: z
      .array(
        scanItemSchema
          .omit({ id: true })
          .extend({ weightGrams: visionItemSchema.shape.weightGrams }),
      )
      .min(1)
      .max(20),
  }),
])
type CacheResult = z.infer<typeof cacheSchema>

/** Mesma tolerância da correção pelo coach (chat/meal-correction.ts). */
const MACROS_WEIGHT_TOLERANCE = 1.05

/**
 * 05/11 (S1): alternativa passa pelo mesmo saneamento do item; a que sair
 * absurda (tetos de uma refeição ou macros mais pesados que o alimento) some.
 */
function sanitizeAlternatives(item: VisionAnalysis['items'][number]): ScanAlternative[] {
  const out: ScanAlternative[] = []
  for (const alt of item.alternatives ?? []) {
    const { calories, protein, carbs, fat, fiber } = sanitizeVisionResult(
      { ...alt, confidence: 1 },
      Number.POSITIVE_INFINITY,
    )
    const values = { calories, protein, carbs, fat, fiber }
    if (isImplausibleMeal(values)) continue
    if (protein + carbs + fat > item.weightGrams * MACROS_WEIGHT_TOLERANCE) continue
    out.push({ name: alt.name, ...values })
  }
  return out
}

async function readCache(fastify: FastifyInstance, hash: string): Promise<CacheResult | null> {
  try {
    const [row] = await fastify.db<{ result: CacheResult }[]>`
      SELECT result FROM scan_cache
      WHERE image_hash = ${hash} AND created_at > NOW() - interval '24 hours'
    `
    const cached = cacheSchema.safeParse(row?.result)
    return cached.success ? cached.data : null
  } catch (err) {
    fastify.log.warn(err, 'Falha ao ler scan_cache — seguindo sem cache')
    return null
  }
}

function writeCache(fastify: FastifyInstance, hash: string, result: CacheResult): void {
  // try/catch em volta da tagged template: postgres.js devolve uma promise
  // rejeitada em falhas normais, mas nada garante que a chamada em si nunca
  // lance de forma síncrona. Sem isso, essa classe de erro escaparia daqui e
  // derrubaria analyzePhoto por causa de uma escrita de cache best-effort.
  try {
    void fastify.db`
      INSERT INTO scan_cache (image_hash, result)
      VALUES (${hash}, ${JSON.stringify(result)}::jsonb)
      ON CONFLICT (image_hash) DO UPDATE SET result = EXCLUDED.result, created_at = NOW()
    `.catch((err: unknown) => {
      try {
        fastify.log.warn(err, 'Falha ao gravar scan_cache (best-effort)')
      } catch {
        // nada mais a fazer sem derrubar a request
      }
    })
  } catch (err) {
    try {
      fastify.log.warn(err, 'Falha ao gravar scan_cache (best-effort)')
    } catch {
      // nada mais a fazer sem derrubar a request
    }
  }
}

export type VisionPrompt = 'v3' | 'v4'
type VisionDetail = 'low' | 'high'
export type VisionEffort = 'low' | 'medium' | 'high'

/** Teto de saída por esforço: reasoning tokens consomem o mesmo orçamento do JSON. */
const MAX_TOKENS_BY_EFFORT: Record<VisionEffort, number> = {
  low: 4000,
  medium: 8000,
  high: 12000,
}

/**
 * Chave de cache por combinação prompt/detalhe/esforço. v3 com esforço low
 * mantém exatamente as chaves legadas (rollback e produção inalterados).
 */
export function scannerCacheVersion(
  prompt: VisionPrompt,
  detail: VisionDetail,
  effort: VisionEffort,
): string {
  if (prompt === 'v4') return `${SCANNER_ANALYSIS_VERSION_V4}:${detail}:${effort}`
  const legacy = detail === 'high' ? `${SCANNER_ANALYSIS_VERSION}:high` : SCANNER_ANALYSIS_VERSION
  return effort === 'low' ? legacy : `${legacy}:effort-${effort}`
}

/**
 * C8 (pente fino 25/11): vai ao modelo o mesmo JSON schema estrito, mas sem o
 * parser automático do SDK. Com ele, `completions.parse` rodava o schema
 * estrito na resposta e uma alternativa a mais derrubava a análise inteira
 * antes do schema de leitura. Quem lê é `visionAnalysisReadSchema`.
 */
const { type, json_schema } = zodResponseFormat(visionAnalysisSchema, 'food_analysis')
const VISION_RESPONSE_FORMAT = { type, json_schema }
const v4Format = zodResponseFormat(visionAnalysisSchemaV4, 'food_analysis')
const VISION_RESPONSE_FORMAT_V4 = { type: v4Format.type, json_schema: v4Format.json_schema }

/**
 * Única fonte do que muda por prompt/esforço na requisição. Produção e o
 * avaliador usam a mesma função, então a medição reflete o que seria enviado.
 */
export function visionRequestOptions(prompt: VisionPrompt, effort: VisionEffort) {
  const isV4 = prompt === 'v4'
  return {
    systemPrompt: isV4 ? VISION_SYSTEM_PROMPT_V4 : VISION_SYSTEM_PROMPT,
    response_format: isV4 ? VISION_RESPONSE_FORMAT_V4 : VISION_RESPONSE_FORMAT,
    max_tokens: MAX_TOKENS_BY_EFFORT[effort],
    reasoning_effort: effort,
  }
}

/**
 * Analisa a foto de um prato via OpenAI Vision e retorna a estimativa nutricional.
 * Recebe a imagem como data URL base64 (data:image/...;base64,...).
 * userId null = convidado sem conta: cai no teto global de convidados.
 */
export async function analyzePhoto(
  fastify: FastifyInstance,
  imageDataUrl: string,
  userId: string | null,
  idempotencyKey?: string,
): Promise<ScanResponse> {
  if (userId === null) {
    assertAiTariffConfigured('guest_scanner')
    return analyzePhotoCore(fastify, imageDataUrl, userId)
  }
  const { result, receipt } = await runCreditOperation(
    fastify,
    { userId, key: idempotencyKey, payload: { image: imageDataUrl }, type: 'photo', costUnits: 15 },
    () => analyzePhotoCore(fastify, imageDataUrl, userId),
  )
  return receipt ? { ...result, credit_receipt: receipt } : result
}

async function analyzePhotoCore(
  fastify: FastifyInstance,
  imageDataUrl: string,
  userId: string | null,
): Promise<ScanResponse> {
  await checkDailyQuota(fastify, userId, 'vision')

  const detail = env.OPENAI_VISION_DETAIL
  const effort = env.OPENAI_VISION_REASONING_EFFORT
  // A chave vem de scannerCacheVersion (prompt, detalhe, esforço); v3 + low mantém as chaves legadas (rollback).
  const options = visionRequestOptions(env.OPENAI_VISION_PROMPT, effort)
  const cacheVersion = scannerCacheVersion(env.OPENAI_VISION_PROMPT, detail, effort)
  const hash = createHash('sha256').update(`${cacheVersion}:${imageDataUrl}`).digest('hex')
  const cached = await readCache(fastify, hash)
  if (cached) {
    if (cached.notFood)
      throw new AppError(422, 'NOT_FOOD', 'Não identificamos comida nesta imagem.')
    return { items: cached.items.map((item) => ({ id: randomUUID(), ...item })) }
  }

  let analysis: VisionAnalysis
  let stage: 'provider' | 'response' = 'provider'
  try {
    const completion = await fastify.openai.beta.chat.completions.parse({
      model: env.OPENAI_VISION_MODEL,
      // I5.2: fallbacks do OpenRouter (spread não dispara excess-property check).
      ...buildModelsField(env.OPENAI_VISION_MODEL, env.OPENAI_FALLBACK_MODELS),
      messages: [
        { role: 'system', content: options.systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analise esta refeição e estime os valores nutricionais.' },
            { type: 'image_url', image_url: { url: imageDataUrl, detail } },
          ],
        },
      ],
      response_format: options.response_format,
      // GPT-5 (reasoning + visão): sem temperature custom e com teto folgado pra
      // os reasoning tokens não estourarem antes do JSON da análise.
      max_tokens: options.max_tokens,
      // Padrão low: análise de foto não precisa raciocínio profundo e reduz latência.
      reasoning_effort: options.reasoning_effort,
    })

    stage = 'response'
    logAiUsage(fastify, {
      feature: 'vision',
      model: env.OPENAI_VISION_MODEL,
      userId,
      usage: completion.usage,
      finishReason: completion.choices[0]?.finish_reason ?? null,
    })
    // Resposta cortada pelo teto de tokens nunca vira resultado parcial.
    if (completion.choices[0]?.finish_reason === 'length')
      throw new Error('Resposta da visão truncada (finish_reason length)')
    const parsed = completion.choices[0].message.parsed
    if (!parsed) throw new Error('OpenAI retornou análise vazia')
    analysis = (
      env.OPENAI_VISION_PROMPT === 'v4' ? visionAnalysisReadSchemaV4 : visionAnalysisReadSchema
    ).parse(parsed)
    if (analysis.is_food && analysis.items.length === 0) throw new Error('Análise sem alimentos')
  } catch (err) {
    // O SDK lança isto no parse, antes de `stage` mudar: também é falha de resposta.
    if (err instanceof LengthFinishReasonError) stage = 'response'
    // Erros do SDK podem incluir cabeçalhos e conteúdo devolvido pelo provedor.
    fastify.log.error(
      { stage, upstreamStatus: err instanceof APIError ? (err.status ?? null) : null },
      'Erro ao analisar foto via Vision',
    )
    throw new AppError(502, 'VISION_ERROR', 'Não foi possível analisar a imagem. Tente novamente.')
  }

  if (!analysis.is_food) {
    writeCache(fastify, hash, { version: 2, notFood: true })
    throw new AppError(422, 'NOT_FOOD', 'Não identificamos comida nesta imagem.')
  }

  const items = analysis.items.map((item) => ({
    name: item.name,
    weightGrams: item.weightGrams,
    // Uma panela pode exceder o teto de uma porção sem ser uma saída absurda.
    ...sanitizeVisionResult(item, Math.max(VISION_MAX_KCAL, item.weightGrams * 9)),
    alternatives: sanitizeAlternatives(item),
  }))
  writeCache(fastify, hash, { version: 2, notFood: false, items })
  return { items: items.map((item) => ({ id: randomUUID(), ...item })) }
}
