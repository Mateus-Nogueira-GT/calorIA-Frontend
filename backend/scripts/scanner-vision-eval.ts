import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'
import { z } from 'zod'
import {
  __resetReferenceFoodsCache,
  loadReferenceFoods,
} from '../src/modules/scanner/scanner.reference.js'
import type { scanItemSchema } from '../src/modules/scanner/scanner.schemas.js'
import {
  type VisionEffort,
  type VisionPrompt,
  analyzePhoto,
  visionRequestOptions,
} from '../src/modules/scanner/scanner.service.js'
import { env } from '../src/shared/env.js'
import { AppError } from '../src/shared/errors.js'
import { type DbRoute, fakeFastify } from '../src/shared/testing/fake-fastify.js'

const labels = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9_-]+$/i)
      .max(64),
    file: z.string().min(1),
    group: z.enum(['development', 'holdout']),
    category: z
      .string()
      .regex(/^[a-z0-9_-]+$/i)
      .max(64),
    expected: z
      .array(
        z
          .object({
            names: z.array(z.string().trim().min(1)).min(1),
            weightGrams: z.number().finite().positive().optional(),
            calories: z.number().finite().positive().optional(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict()

export const manifestSchema = z
  .array(labels)
  .min(1)
  .refine(
    (rows) => new Set(rows.map(({ id }) => id)).size === rows.length,
    'IDs das fotos devem ser únicos',
  )
type Labels = z.infer<typeof labels>
type Detail = 'low' | 'high'
type Reference = Awaited<ReturnType<typeof loadReferenceFoods>>
export type Variant = {
  name: string
  /** `reference`: tabela carregada (só com SCANNER_EVAL_REFERENCE); variantes v4 a enviam como a produção. */
  apply: (
    params: ChatCompletionCreateParamsNonStreaming,
    reference?: Reference,
  ) => ChatCompletionCreateParamsNonStreaming
}

const num = z.union([
  z.number().finite(),
  z.string().trim().min(1).pipe(z.coerce.number().finite()),
])
/** Linhas de `foods` exatamente como o SELECT de loadReferenceFoods as devolve. */
const referenceRowsSchema = z
  .array(
    z.object({
      scanner_key: z.string().min(1),
      name: z.string().min(1),
      calories: num.nullable(),
      protein_g: num.nullable(),
      carbs_g: num.nullable(),
      fat_g: num.nullable(),
      fiber_g: num.nullable(),
      serving_label: z.string().nullable(),
      serving_size_g: num.nullable(),
    }),
  )
  .min(1)
export type ReferenceRows = z.input<typeof referenceRowsSchema>

/** SCANNER_EVAL_REFERENCE: valida antes de qualquer chamada paga; erros não carregam o conteúdo. */
export async function loadReferenceRows(file: string): Promise<ReferenceRows> {
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
  if (!referenceRowsSchema.safeParse(raw).success)
    throw new Error('Referência de avaliação inválida')
  return raw as ReferenceRows // linhas cruas, como o banco as devolveria
}
type Item = z.infer<typeof scanItemSchema>
type Outcome = 'food' | 'not_food' | 'technical_error'

const requestSchema = z.object({
  messages: z.array(
    z.object({
      content: z.union([
        z.string(),
        z.array(
          z.union([
            z.object({ type: z.literal('text'), text: z.string() }),
            z.object({ type: z.literal('image_url'), image_url: z.object({ url: z.string() }) }),
          ]),
        ),
      ]),
    }),
  ),
})
const metadataSchema = z.object({
  model: z.string().optional(),
  provider: z.string().optional(),
  usage: z
    .object({
      total_tokens: z.number().finite().nonnegative().optional(),
      cost: z.number().finite().nonnegative().optional(),
    })
    .nullish(),
})

const upstreamStatusSchema = z.object({ status: z.number().int().min(400).max(599) })

type AskProvider = (params: ChatCompletionCreateParamsNonStreaming) => Promise<unknown>
type Attempt = Awaited<ReturnType<typeof runAttempt>>

export function detailVariant(detail: Detail): Variant {
  return { name: detail, apply: (params) => withDetail(params, detail) }
}

const configVariants: Record<string, { prompt: VisionPrompt; effort: VisionEffort }> = {
  'v3-low': { prompt: 'v3', effort: 'low' },
  'v4-low': { prompt: 'v4', effort: 'low' },
  'v4-medium': { prompt: 'v4', effort: 'medium' },
}

/**
 * Troca prompt, schema, esforço e teto de saída; o detalhe da imagem fica como configurado.
 * A resposta é lida pelo schema de env.OPENAI_VISION_PROMPT (analyzePhoto não muda). Os dois
 * schemas de leitura só diferem em scaleReference, que o avaliador não lê: métricas idênticas.
 */
function configVariant(name: string): Variant {
  const { prompt, effort } = configVariants[name]
  return {
    name,
    apply: (params, reference) => {
      const { systemPrompt, ...options } = visionRequestOptions(
        prompt,
        effort,
        prompt === 'v4' ? reference : undefined,
      )
      if (params.messages.filter(({ role }) => role === 'system').length !== 1)
        throw new Error('Esperada uma mensagem de sistema por chamada do scanner')
      const messages = params.messages.map((message) =>
        message.role === 'system' ? { ...message, content: systemPrompt } : message,
      )
      return { ...params, ...options, messages }
    },
  }
}

export function parseVariants(csv?: string): Variant[] {
  const names = (csv?.trim() ? csv : 'low,high').split(',').map((name) => name.trim())
  const known = (name: string) => name === 'low' || name === 'high' || name in configVariants
  if (new Set(names).size !== names.length || !names.every(known))
    throw new Error('Variantes inválidas ou duplicadas')
  return names.map((name) =>
    name in configVariants ? configVariant(name) : detailVariant(name as Detail),
  )
}

function withDetail(params: unknown, detail: Detail): ChatCompletionCreateParamsNonStreaming {
  const { messages } = requestSchema.parse(params)
  const request = params as ChatCompletionCreateParamsNonStreaming
  let imageCount = 0
  const updated = request.messages.map((message, index) => {
    const original = messages[index].content
    if (message.role !== 'user' || !Array.isArray(original)) return message
    return {
      ...message,
      content: original.map((part) => {
        if (part.type !== 'image_url') return part
        imageCount += 1
        return { ...part, image_url: { ...part.image_url, detail } }
      }),
    }
  })
  if (imageCount !== 1) throw new Error('Esperada uma imagem por chamada do scanner')
  return { ...request, messages: updated }
}

async function runAttempt(
  image: string,
  variant: Variant,
  ask: AskProvider,
  referenceRows?: ReferenceRows,
) {
  let metadata: z.infer<typeof metadataSchema> = {}
  let providerFailed = false
  let upstreamStatus: number | null = null
  // Mesmas consultas de loadReferenceFoods: detecção da coluna e SELECT das linhas.
  const routes: DbRoute[] = referenceRows
    ? [
        ['information_schema', [{ n: 1 }]],
        ['FROM foods', referenceRows],
      ]
    : []
  const { fastify } = fakeFastify(routes, {
    chatCreate: async (params) => {
      const request = variant.apply(params as ChatCompletionCreateParamsNonStreaming, reference)
      try {
        const completion = await ask(request)
        const parsed = metadataSchema.safeParse(completion)
        if (parsed.success) metadata = parsed.data
        return completion
      } catch (error) {
        providerFailed = true
        const parsed = upstreamStatusSchema.safeParse(error)
        upstreamStatus = parsed.success ? parsed.data.status : null
        throw error
      }
    },
  })
  // Cache zerado a cada tentativa: as variantes não compartilham a tabela carregada.
  __resetReferenceFoodsCache()
  const reference = referenceRows ? await loadReferenceFoods(fastify) : undefined
  const startedAt = performance.now()
  let items: Item[] = []
  let outcome: Outcome
  try {
    ;({ items } = await analyzePhoto(fastify, image, null))
    outcome = 'food'
  } catch (error) {
    outcome =
      error instanceof AppError && error.code === 'NOT_FOOD' ? 'not_food' : 'technical_error'
  }
  return {
    outcome,
    items,
    upstreamStatus,
    technicalFailure:
      outcome === 'technical_error'
        ? providerFailed
          ? 'provider_or_sdk'
          : 'scanner_contract'
        : null,
    model: metadata.model ?? null,
    provider: metadata.provider ?? null,
    tokens: metadata.usage?.total_tokens ?? null,
    costUsd: metadata.usage?.cost ?? null,
    durationMs: performance.now() - startedAt,
  }
}

function normalize(name: string) {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function score(expected: Labels['expected'], attempt: Pick<Attempt, 'items' | 'outcome'>) {
  const names = expected.map((item) => new Set(item.names.map(normalize)))
  const predictions = attempt.items.map((item) => normalize(item.name))
  const matched = predictions.map(() => -1)

  // Maximiza os pares um a um quando dois rótulos aceitam o mesmo nome.
  function match(expectedIndex: number, visited: Set<number>): boolean {
    for (const [predictionIndex, name] of predictions.entries()) {
      if (!names[expectedIndex].has(name) || visited.has(predictionIndex)) continue
      visited.add(predictionIndex)
      const previous = matched[predictionIndex]
      if (previous === -1 || match(previous, visited)) {
        matched[predictionIndex] = expectedIndex
        return true
      }
    }
    return false
  }
  for (const index of expected.keys()) match(index, new Set())

  const matches = matched.filter((index) => index !== -1).length
  const pairs = matched.flatMap((expectedIndex, predictionIndex) =>
    expectedIndex === -1
      ? []
      : [{ label: expected[expectedIndex], item: attempt.items[predictionIndex] }],
  )
  // Sem rótulo (ou sem valor previsto) não há amostra: nunca conta como zero.
  const percent = (reference: number | undefined, actual: number | null | undefined) =>
    reference !== undefined && actual != null
      ? [(Math.abs(reference - actual) / reference) * 100]
      : []
  const weightErrors = pairs.flatMap(({ label, item }) =>
    label.weightGrams !== undefined && item.weightGrams != null
      ? [Math.abs(label.weightGrams - item.weightGrams)]
      : [],
  )
  const weightPercentErrors = pairs.flatMap(({ label, item }) =>
    percent(label.weightGrams, item.weightGrams),
  )
  const caloriesPercentErrors = pairs.flatMap(({ label, item }) =>
    percent(label.calories, item.calories),
  )
  const technicalError = attempt.outcome === 'technical_error'
  const omissions = technicalError ? 0 : expected.length - matches
  const extras = attempt.items.length - matches
  return {
    matches,
    omissions,
    extras,
    weightErrors,
    weightPercentErrors,
    caloriesPercentErrors,
    expectedItems: technicalError ? 0 : expected.length,
    predictedItems: attempt.items.length,
    tableItems: attempt.items.filter((item) => item.nutritionSource === 'table').length,
    foodPhoto: expected.length > 0,
    falseRejection: expected.length > 0 && attempt.outcome === 'not_food',
    falseAcceptance: expected.length === 0 && attempt.outcome === 'food',
    technicalError,
    foodPhotoWithError: expected.length > 0 && (omissions > 0 || extras > 0),
    photosWithSuspectedSwap: expected.length > 0 && omissions > 0 && extras > 0,
  }
}

function adaptive(low: Attempt, high: Attempt) {
  if (
    low.outcome !== 'not_food' &&
    !low.items.some((item) => item.confidence < 0.6 && (item.alternatives?.length ?? 0) > 0)
  )
    return { ...low, calls: 1 }
  const result = high.outcome === 'food' ? high : low
  return {
    ...result,
    calls: 2,
    tokens: low.tokens !== null && high.tokens !== null ? low.tokens + high.tokens : null,
    costUsd: low.costUsd !== null && high.costUsd !== null ? low.costUsd + high.costUsd : null,
    durationMs: low.durationMs + high.durationMs,
  }
}

function reportAttempt(expected: Labels['expected'], attempt: Attempt, calls = 1) {
  const { items, ...metadata } = attempt
  return {
    ...metadata,
    calls,
    predicted: items.map(({ name, weightGrams, calories }) => ({ name, weightGrams, calories })),
    score: score(expected, attempt),
  }
}

const mimeTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

type Group = Labels['group']

/** SCANNER_EVAL_GROUP: ausente/vazio = todos os grupos; valor desconhecido lança. */
export function parseGroup(value?: string): Group | undefined {
  if (!value) return undefined
  if (value === 'development' || value === 'holdout') return value
  throw new Error('Grupo de avaliação inválido')
}

export async function loadPhotos(
  manifestFile: string,
  maxCalls: number,
  variantCount: number,
  group?: Group,
) {
  const all = manifestSchema.parse(JSON.parse(await readFile(manifestFile, 'utf8')))
  // O filtro vem antes do limite: iterar em development não gasta o holdout.
  const cases = group ? all.filter((row) => row.group === group) : all
  if (!Number.isSafeInteger(maxCalls) || cases.length * variantCount > maxCalls) {
    throw new Error('O manifesto excede o limite explícito de chamadas')
  }
  return Promise.all(
    cases.map(async (photo) => {
      const mime = mimeTypes[extname(photo.file).toLowerCase()]
      if (!mime) throw new Error('Formato não suportado para avaliação')
      const bytes = await readFile(resolve(dirname(manifestFile), photo.file))
      const image = `data:${mime};base64,${bytes.toString('base64')}`
      if (bytes.length === 0 || image.length > 8_000_000)
        throw new Error('Tamanho de imagem inválido')
      return { ...photo, image }
    }),
  )
}

type Report = ReturnType<typeof reportAttempt>
type EvalResult = {
  id: string
  group: 'development' | 'holdout'
  category: string
  expected: Labels['expected']
  attempts: Record<string, Report>
  adaptiveSimulation?: Report
}

export async function evaluatePhotos(
  photos: Awaited<ReturnType<typeof loadPhotos>>,
  ask: AskProvider,
  variants: Variant[],
  referenceRows?: ReferenceRows,
) {
  // A produção só lê a tabela com o prompt v4; sem isso o resultado não seria o da produção.
  if (referenceRows && env.OPENAI_VISION_PROMPT !== 'v4')
    throw new Error('SCANNER_EVAL_REFERENCE requer OPENAI_VISION_PROMPT=v4')
  const names = variants.map(({ name }) => name)
  if (variants.length === 0 || new Set(names).size !== names.length)
    throw new Error('Variantes inválidas ou duplicadas')
  const isLowHigh = names.length === 2 && names.includes('low') && names.includes('high')
  const results: EvalResult[] = []
  for (const [index, { id, group, category, expected, image }] of photos.entries()) {
    // Rotaciona a ordem entre fotos para reduzir viés de aquecimento.
    const shift = index % variants.length
    const order = [...variants.slice(shift), ...variants.slice(0, shift)]
    const ran = new Map<string, Attempt>()
    for (const variant of order)
      ran.set(variant.name, await runAttempt(image, variant, ask, referenceRows))
    const attempts = Object.fromEntries(
      names.map((name) => [name, reportAttempt(expected, ran.get(name) as Attempt)]),
    )
    const result = { id, group, category, expected, attempts }
    if (!isLowHigh) {
      results.push(result)
      continue
    }
    const simulated = adaptive(ran.get('low') as Attempt, ran.get('high') as Attempt)
    results.push({
      ...result,
      adaptiveSimulation: reportAttempt(expected, simulated, simulated.calls),
    })
  }
  return results
}

type Result = EvalResult
function summarize(attempts: Report[]) {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const ratio = (numerator: number, denominator: number) =>
    denominator > 0 ? numerator / denominator : null
  const count = (value: (attempt: Report) => boolean) => attempts.filter(value).length
  const latencies = attempts.map(({ durationMs }) => durationMs).sort((a, b) => a - b)
  const costs = attempts.flatMap(({ costUsd }) => (costUsd === null ? [] : [costUsd]))
  const weights = attempts.flatMap(({ score }) => score.weightErrors)
  const weightPercents = attempts.flatMap(({ score }) => score.weightPercentErrors)
  const caloriesPercents = attempts.flatMap(({ score }) => score.caloriesPercentErrors)
  const matches = sum(attempts.map(({ score }) => score.matches))
  const foodPhotos = count(({ score }) => score.foodPhoto)
  const foodErrors = count(({ score }) => score.foodPhotoWithError)
  const tableItems = sum(attempts.map(({ score }) => score.tableItems))
  return {
    photos: attempts.length,
    foodPhotos,
    foodErrors,
    foodPhotoErrorRate: ratio(foodErrors, foodPhotos),
    precision: ratio(matches, sum(attempts.map(({ score }) => score.predictedItems))),
    tableItems,
    tableItemFraction: ratio(tableItems, sum(attempts.map(({ score }) => score.predictedItems))),
    recall: ratio(matches, sum(attempts.map(({ score }) => score.expectedItems))),
    omissions: sum(attempts.map(({ score }) => score.omissions)),
    suspectedSwaps: count(({ score }) => score.photosWithSuspectedSwap),
    falseRejections: count(({ score }) => score.falseRejection),
    falseAcceptances: count(({ score }) => score.falseAcceptance),
    technicalErrors: count(({ score }) => score.technicalError),
    secondCalls: count(({ calls }) => calls === 2),
    weightMeanAbsoluteErrorGrams: ratio(sum(weights), weights.length),
    weightSamples: weights.length,
    weightMeanAbsolutePercentError: ratio(sum(weightPercents), weightPercents.length),
    weightPercentSamples: weightPercents.length,
    caloriesMeanAbsolutePercentError: ratio(sum(caloriesPercents), caloriesPercents.length),
    caloriesPercentSamples: caloriesPercents.length,
    p50Ms: latencies[Math.ceil(latencies.length * 0.5) - 1] ?? null,
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
    meanCostUsd: costs.length === attempts.length ? ratio(sum(costs), costs.length) : null,
    measuredCosts: costs.length,
  }
}

function summarizeVariants(rows: Result[]) {
  const names = [...new Set(rows.flatMap((row) => Object.keys(row.attempts)))]
  const adaptiveRows = rows.flatMap((row) =>
    row.adaptiveSimulation ? [row.adaptiveSimulation] : [],
  )
  return {
    variants: Object.fromEntries(
      names.map((name) => [name, summarize(rows.map((row) => row.attempts[name]))]),
    ),
    ...(adaptiveRows.length > 0 ? { adaptiveSimulation: summarize(adaptiveRows) } : {}),
  }
}

export function summarizeResults(results: Result[]) {
  return Object.fromEntries(
    ['development', 'holdout'].map((group) => {
      const rows = results.filter((row) => row.group === group)
      const categories = [...new Set(rows.map((row) => row.category))]
      return [
        group,
        {
          ...summarizeVariants(rows),
          categories: Object.fromEntries(
            categories.map((category) => [
              category,
              summarizeVariants(rows.filter((row) => row.category === category)),
            ]),
          ),
        },
      ]
    }),
  )
}
