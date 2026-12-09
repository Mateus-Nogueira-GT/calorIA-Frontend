import OpenAI from 'openai'
import { env } from '../src/shared/env.js'
import {
  evaluatePhotos,
  loadPhotos,
  loadReferenceRows,
  parseGroup,
  parseVariants,
  summarizeResults,
} from './scanner-vision-eval.js'

async function main() {
  const [manifestFile, maxCalls, ...extra] = process.argv.slice(2)
  if (process.env.AI_MODEL_SMOKE !== '1' || !manifestFile || !maxCalls || extra.length > 0) {
    throw new Error('Requer AI_MODEL_SMOKE=1 e argumentos <manifesto.json> <máximo-de-chamadas>')
  }
  if (
    new URL(env.OPENAI_BASE_URL).origin !== 'https://openrouter.ai' ||
    !env.OPENAI_API_KEY.trim()
  ) {
    throw new Error('Requer OpenRouter configurado')
  }

  const variants = parseVariants(process.env.SCANNER_EVAL_VARIANTS || undefined)
  const group = parseGroup(process.env.SCANNER_EVAL_GROUP)
  const photos = await loadPhotos(manifestFile, Number(maxCalls), variants.length, group)
  // Validada antes de qualquer chamada: JSON ruim não gasta a cota.
  const referenceFile = process.env.SCANNER_EVAL_REFERENCE
  const referenceRows = referenceFile ? await loadReferenceRows(referenceFile) : undefined
  const client = new OpenAI({
    apiKey: env.OPENAI_API_KEY,
    baseURL: env.OPENAI_BASE_URL,
    timeout: 50_000,
    maxRetries: 0,
  })
  const results = await evaluatePhotos(
    photos,
    (params) => client.beta.chat.completions.parse(params),
    variants,
    referenceRows,
  )
  console.log(
    JSON.stringify(
      {
        requestedModel: env.OPENAI_VISION_MODEL,
        requestedFallbacks: env.OPENAI_FALLBACK_MODELS ?? null,
        reference: referenceRows ? { foods: referenceRows.length } : null,
        calls: photos.length * variants.length,
        summary: summarizeResults(results),
        results,
      },
      null,
      2,
    ),
  )
  if (
    results.every(({ attempts }) =>
      Object.values(attempts).every(({ outcome }) => outcome === 'technical_error'),
    )
  )
    process.exitCode = 1
}

main().catch(() => {
  // Erros do SDK e do manifesto podem carregar dados da requisição ou caminhos privados.
  console.error(
    'Avaliação não executada. Confira opt-in, ambiente, manifesto e limite de chamadas.',
  )
  process.exitCode = 1
})
