import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { APIError } from 'openai/error.js'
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
  buildVisionAnalysisSchemaWithReference,
  scanItemSchema,
  visionAnalysisReadSchema,
  visionAnalysisReadSchemaV4,
  visionAnalysisReadSchemaWithReference,
  visionAnalysisSchema,
  visionAnalysisSchemaV4,
  visionItemSchema,
} from './scanner.schemas.js'

import {
  SCANNER_ANALYSIS_VERSION,
  SCANNER_ANALYSIS_VERSION_V4,
  VISION_SYSTEM_PROMPT,
  VISION_SYSTEM_PROMPT_V4,
  referencePromptSection,
} from './scanner.prompt.js'
import { type ReferenceFood, loadReferenceFoods, nutritionFor } from './scanner.reference.js'

const cacheItemV3 = scanItemSchema
  .omit({ id: true })
  .extend({ weightGrams: visionItemSchema.shape.weightGrams })
// version 2 (Plano 2, sem tabela) não carrega a origem nem a medida caseira.
const cacheItemV2 = cacheItemV3.omit({ nutritionSource: true, householdMeasure: true })

/**
 * version 2: caminho sem tabela de referência (v3, ou v4 sem a 037), mantido
 * para o rollback reaproveitar as entradas. version 3: v4 com a tabela.
 */
const cacheSchema = z.union([
  z.discriminatedUnion('notFood', [
    z.object({ version: z.literal(2), notFood: z.literal(true) }),
    z.object({
      version: z.literal(2),
      notFood: z.literal(false),
      items: z.array(cacheItemV2).min(1).max(20),
    }),
  ]),
  z.discriminatedUnion('notFood', [
    z.object({ version: z.literal(3), notFood: z.literal(true) }),
    z.object({
      version: z.literal(3),
      notFood: z.literal(false),
      items: z.array(cacheItemV3).min(1).max(20),
    }),
  ]),
])
type CacheResult = z.infer<typeof cacheSchema>
type CacheVersion = CacheResult['version']

type VisionAnalysisWithReference = Omit<VisionAnalysis, 'items'> & {
  items: (VisionAnalysis['items'][number] & { referenceKey?: string | null })[]
}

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

/** Só devolve a entrada da versão esperada: os dois caminhos nunca leem o formato um do outro. */
async function readCache(
  fastify: FastifyInstance,
  hash: string,
  version: CacheVersion,
): Promise<CacheResult | null> {
  try {
    const [row] = await fastify.db<{ result: CacheResult }[]>`
      SELECT result FROM scan_cache
      WHERE image_hash = ${hash} AND created_at > NOW() - interval '24 hours'
    `
    const cached = cacheSchema.safeParse(row?.result)
    return cached.success && cached.data.version === version ? cached.data : null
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
 * Com o fingerprint da tabela de referência (só v4), ganha `:ref-<fingerprint>`:
 * mudar a tabela invalida as análises calculadas com a anterior.
 */
export function scannerCacheVersion(
  prompt: VisionPrompt,
  detail: VisionDetail,
  effort: VisionEffort,
  fingerprint?: string,
): string {
  const ref = fingerprint ? `:ref-${fingerprint}` : ''
  if (prompt === 'v4') return `${SCANNER_ANALYSIS_VERSION_V4}:${detail}:${effort}${ref}`
  const legacy = detail === 'high' ? `${SCANNER_ANALYSIS_VERSION}:high` : SCANNER_ANALYSIS_VERSION
  return `${effort === 'low' ? legacy : `${legacy}:effort-${effort}`}${ref}`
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

type VisionReference = { foods: ReferenceFood[]; fingerprint: string }
type ReferenceRequest = {
  systemPrompt: string
  response_format: typeof VISION_RESPONSE_FORMAT
}

/** Prompt e schema com a tabela, por fingerprint; guarda só os últimos 4. */
const referenceRequests = new Map<string, ReferenceRequest>()
const REFERENCE_REQUESTS_MAX = 4

function referenceRequest({ foods, fingerprint }: VisionReference): ReferenceRequest {
  const hit = referenceRequests.get(fingerprint)
  if (hit) return hit
  const keys = foods.map((food) => food.key) as [string, ...string[]]
  const format = zodResponseFormat(buildVisionAnalysisSchemaWithReference(keys), 'food_analysis')
  const built = {
    systemPrompt: `${VISION_SYSTEM_PROMPT_V4}\n\n${referencePromptSection(foods)}`,
    response_format: { type: format.type, json_schema: format.json_schema },
  }
  referenceRequests.set(fingerprint, built)
  if (referenceRequests.size > REFERENCE_REQUESTS_MAX) {
    const oldest = referenceRequests.keys().next().value
    if (oldest !== undefined) referenceRequests.delete(oldest)
  }
  return built
}

/** A tabela só entra com o prompt v4 e pelo menos um alimento carregado. */
function usesReference(
  prompt: VisionPrompt,
  reference?: VisionReference,
): reference is VisionReference {
  return prompt === 'v4' && reference !== undefined && reference.foods.length > 0
}

/**
 * Única fonte do que muda por prompt/esforço na requisição. Produção e o
 * avaliador usam a mesma função, então a medição reflete o que seria enviado.
 * Com `reference` (só v4, lista não vazia), o prompt ganha a seção da tabela e
 * o schema ganha `referenceKey`; sem ela, a requisição é a do Plano 2.
 */
export function visionRequestOptions(
  prompt: VisionPrompt,
  effort: VisionEffort,
  reference?: VisionReference,
) {
  const isV4 = prompt === 'v4'
  const withReference = usesReference(prompt, reference) ? referenceRequest(reference) : null
  return {
    systemPrompt:
      withReference?.systemPrompt ?? (isV4 ? VISION_SYSTEM_PROMPT_V4 : VISION_SYSTEM_PROMPT),
    response_format:
      withReference?.response_format ?? (isV4 ? VISION_RESPONSE_FORMAT_V4 : VISION_RESPONSE_FORMAT),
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
  const prompt = env.OPENAI_VISION_PROMPT
  // Tabela de referência só no v4; antes do cache, porque o fingerprint faz parte da chave.
  const loaded = prompt === 'v4' ? await loadReferenceFoods(fastify) : undefined
  const reference = usesReference(prompt, loaded) ? loaded : undefined
  const foodsByKey = new Map(reference?.foods.map((food) => [food.key, food]))
  const version: CacheVersion = reference ? 3 : 2
  // A chave vem de scannerCacheVersion (prompt, detalhe, esforço, tabela); v3 + low mantém as chaves legadas (rollback).
  const options = visionRequestOptions(prompt, effort, reference)
  const cacheVersion = scannerCacheVersion(prompt, detail, effort, reference?.fingerprint)
  const hash = createHash('sha256').update(`${cacheVersion}:${imageDataUrl}`).digest('hex')
  const cached = await readCache(fastify, hash, version)
  if (cached) {
    if (cached.notFood)
      throw new AppError(422, 'NOT_FOOD', 'Não identificamos comida nesta imagem.')
    return { items: cached.items.map((item) => ({ id: randomUUID(), ...item })) }
  }

  let analysis: VisionAnalysisWithReference
  let stage: 'provider' | 'response' = 'provider'
  try {
    // `create`, não `beta...parse`: o parse do SDK lança LengthFinishReasonError antes de
    // devolver a resposta, e os tokens de uma resposta truncada sumiam de ai_usage (e da quota).
    const completion = await fastify.openai.chat.completions.create({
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
    const content = completion.choices[0]?.message?.content
    if (!content) throw new Error('OpenAI retornou análise vazia')
    const parsed: unknown = JSON.parse(content)
    analysis = (
      reference
        ? visionAnalysisReadSchemaWithReference
        : prompt === 'v4'
          ? visionAnalysisReadSchemaV4
          : visionAnalysisReadSchema
    ).parse(parsed)
    if (analysis.is_food && analysis.items.length === 0) throw new Error('Análise sem alimentos')
  } catch (err) {
    // Erros do SDK podem incluir cabeçalhos e conteúdo devolvido pelo provedor.
    fastify.log.error(
      { stage, upstreamStatus: err instanceof APIError ? (err.status ?? null) : null },
      'Erro ao analisar foto via Vision',
    )
    throw new AppError(502, 'VISION_ERROR', 'Não foi possível analisar a imagem. Tente novamente.')
  }

  if (!analysis.is_food) {
    writeCache(fastify, hash, { version, notFood: true })
    throw new AppError(422, 'NOT_FOOD', 'Não identificamos comida nesta imagem.')
  }

  const items = analysis.items.map((item) => {
    // Chave ausente, null ou fora da tabela: valores do modelo.
    const food = item.referenceKey ? foodsByKey.get(item.referenceKey) : undefined
    // Tabela × peso substitui os nutrientes antes do saneamento (mesmo teto); confiança fica.
    const values = food ? { ...item, ...nutritionFor(food, item.weightGrams) } : item
    return {
      name: item.name,
      weightGrams: item.weightGrams,
      // Uma panela pode exceder o teto de uma porção sem ser uma saída absurda.
      ...sanitizeVisionResult(values, Math.max(VISION_MAX_KCAL, item.weightGrams * 9), {
        skipKcalMismatch: food !== undefined,
      }),
      alternatives: sanitizeAlternatives(item),
      // Sem tabela em uso, a resposta é a do Plano 2 (sem nutritionSource).
      ...(reference && { nutritionSource: food ? ('table' as const) : ('ai' as const) }),
      ...(food?.household && { householdMeasure: food.household }),
    }
  })
  writeCache(fastify, hash, { version, notFood: false, items })
  return { items: items.map((item) => ({ id: randomUUID(), ...item })) }
}
