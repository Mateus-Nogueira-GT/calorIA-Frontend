import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'
import { z } from 'zod'
import type { scanItemSchema } from '../src/modules/scanner/scanner.schemas.js'
import { analyzePhoto } from '../src/modules/scanner/scanner.service.js'
import { AppError } from '../src/shared/errors.js'
import { fakeFastify } from '../src/shared/testing/fake-fastify.js'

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

async function runAttempt(image: string, detail: Detail, ask: AskProvider) {
  let metadata: z.infer<typeof metadataSchema> = {}
  let providerFailed = false
  let upstreamStatus: number | null = null
  const { fastify } = fakeFastify([], {
    parse: async (params) => {
      const request = withDetail(params, detail)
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
  const weightErrors = matched.flatMap((expectedIndex, predictionIndex) => {
    if (expectedIndex === -1) return []
    const reference = expected[expectedIndex].weightGrams
    const actual = attempt.items[predictionIndex].weightGrams
    return reference !== undefined && actual != null ? [Math.abs(reference - actual)] : []
  })
  const technicalError = attempt.outcome === 'technical_error'
  const omissions = technicalError ? 0 : expected.length - matches
  const extras = attempt.items.length - matches
  return {
    matches,
    omissions,
    extras,
    weightErrors,
    expectedItems: technicalError ? 0 : expected.length,
    predictedItems: attempt.items.length,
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
    predicted: items.map(({ name, weightGrams }) => ({ name, weightGrams })),
    score: score(expected, attempt),
  }
}

const mimeTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

export async function loadPhotos(manifestFile: string, maxCalls: number) {
  const cases = manifestSchema.parse(JSON.parse(await readFile(manifestFile, 'utf8')))
  if (!Number.isSafeInteger(maxCalls) || cases.length * 2 > maxCalls) {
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

export async function evaluatePhotos(
  photos: Awaited<ReturnType<typeof loadPhotos>>,
  ask: AskProvider,
) {
  const results = []
  for (const [index, { id, group, category, expected, image }] of photos.entries()) {
    // Alterna a ordem entre fotos para reduzir viés de aquecimento.
    const first = index % 2 === 0 ? 'low' : 'high'
    const second = first === 'low' ? 'high' : 'low'
    const attempts = {
      [first]: await runAttempt(image, first, ask),
      [second]: await runAttempt(image, second, ask),
    }
    const low = attempts.low
    const high = attempts.high
    const simulated = adaptive(low, high)
    results.push({
      id,
      group,
      category,
      expected,
      low: reportAttempt(expected, low),
      high: reportAttempt(expected, high),
      adaptiveSimulation: reportAttempt(expected, simulated, simulated.calls),
    })
  }
  return results
}

type Result = Awaited<ReturnType<typeof evaluatePhotos>>[number]
function summarize(attempts: Result['low'][]) {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const ratio = (numerator: number, denominator: number) =>
    denominator > 0 ? numerator / denominator : null
  const count = (value: (attempt: Result['low']) => boolean) => attempts.filter(value).length
  const latencies = attempts.map(({ durationMs }) => durationMs).sort((a, b) => a - b)
  const costs = attempts.flatMap(({ costUsd }) => (costUsd === null ? [] : [costUsd]))
  const weights = attempts.flatMap(({ score }) => score.weightErrors)
  const matches = sum(attempts.map(({ score }) => score.matches))
  const foodPhotos = count(({ score }) => score.foodPhoto)
  const foodErrors = count(({ score }) => score.foodPhotoWithError)
  return {
    photos: attempts.length,
    foodPhotos,
    foodErrors,
    foodPhotoErrorRate: ratio(foodErrors, foodPhotos),
    precision: ratio(matches, sum(attempts.map(({ score }) => score.predictedItems))),
    recall: ratio(matches, sum(attempts.map(({ score }) => score.expectedItems))),
    omissions: sum(attempts.map(({ score }) => score.omissions)),
    suspectedSwaps: count(({ score }) => score.photosWithSuspectedSwap),
    falseRejections: count(({ score }) => score.falseRejection),
    falseAcceptances: count(({ score }) => score.falseAcceptance),
    technicalErrors: count(({ score }) => score.technicalError),
    secondCalls: count(({ calls }) => calls === 2),
    weightMeanAbsoluteErrorGrams: ratio(sum(weights), weights.length),
    weightSamples: weights.length,
    p50Ms: latencies[Math.ceil(latencies.length * 0.5) - 1] ?? null,
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
    meanCostUsd: costs.length === attempts.length ? ratio(sum(costs), costs.length) : null,
    measuredCosts: costs.length,
  }
}

function summarizeVariants(rows: Result[]) {
  return {
    low: summarize(rows.map((row) => row.low)),
    high: summarize(rows.map((row) => row.high)),
    adaptiveSimulation: summarize(rows.map((row) => row.adaptiveSimulation)),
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
