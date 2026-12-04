import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { evaluatePhotos, loadPhotos, score, summarizeResults } from './scanner-vision-eval.js'

const photo = {
  id: 'pf',
  file: 'fixture.jpg',
  image: 'data:image/jpeg;base64,YQ==',
  group: 'holdout' as const,
  category: 'pf',
  expected: [{ names: ['Feijão', 'Feijão carioca'], weightGrams: 100 }],
}
const food = {
  name: '  Feijao carioca ',
  weightGrams: 80,
  calories: 90,
  protein: 5,
  carbs: 16,
  fat: 1,
  fiber: 3,
  confidence: 0.9,
  alternatives: [],
}
const completion = (items: unknown[], isFood = true) => ({
  model: 'provider-model',
  provider: 'test',
  usage: { total_tokens: 120, cost: 0.001 },
  choices: [{ finish_reason: 'stop', message: { parsed: { items, is_food: isFood } } }],
})

describe('avaliação do scanner', () => {
  it('envia a mesma foto e contrato com detalhe diferente e mede a recuperação adaptativa', async () => {
    const requests: unknown[] = []
    const results = await evaluatePhotos([photo], async (params) => {
      requests.push(params)
      const userMessage = params.messages.find(({ role }) => role === 'user')
      const parts = userMessage?.content
      if (!Array.isArray(parts)) throw new Error('Mensagem sem imagem')
      const part = parts.find((value) => value.type === 'image_url')
      if (!part || part.type !== 'image_url') throw new Error('Imagem ausente')
      return part.image_url.detail === 'low' ? completion([], false) : completion([food])
    })

    expect(requests).toHaveLength(2)
    const [low, high] = requests.map((request) => JSON.stringify(request))
    expect(low).toContain(photo.image)
    expect(high).toBe(low.replace('"detail":"low"', '"detail":"high"'))
    expect(results[0].low.score).toMatchObject({ falseRejection: true, omissions: 1 })
    expect(results[0].high.score).toMatchObject({ matches: 1, weightErrors: [20] })
    expect(results[0].adaptiveSimulation).toMatchObject({ calls: 2, tokens: 240, costUsd: 0.002 })
    expect(summarizeResults(results)).toMatchObject({
      holdout: { high: { precision: 1, recall: 1, weightMeanAbsoluteErrorGrams: 20 } },
    })
    expect(JSON.stringify(results)).not.toContain(photo.image)
  })

  it('percorre o transporte e a leitura do SDK com respostas JSON simuladas', async () => {
    const wire: { path: string | undefined; body: string }[] = []
    const server = createServer(async (request, reply) => {
      request.setEncoding('utf8')
      let body = ''
      for await (const chunk of request) body += chunk
      wire.push({ path: request.url, body })
      const isFood = /"detail"\s*:\s*"high"/.test(body)
      const response = {
        ...completion([], isFood),
        id: 'fixture',
        object: 'chat.completion',
        created: 0,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({ is_food: isFood, items: isFood ? [food] : [] }),
            },
          },
        ],
      }
      reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Porta local indisponível')
      const client = new OpenAI({
        apiKey: 'fixture-only',
        baseURL: `http://127.0.0.1:${address.port}/api/v1`,
        maxRetries: 0,
      })
      const [result] = await evaluatePhotos([photo], (params) =>
        client.beta.chat.completions.parse(params),
      )
      expect(result.low.outcome).toBe('not_food')
      expect(result.high.score.matches).toBe(1)
      expect(result.high).toMatchObject({ provider: 'test', tokens: 120, costUsd: 0.001 })
    } finally {
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    }
    expect(wire.map(({ path }) => path)).toEqual([
      '/api/v1/chat/completions',
      '/api/v1/chat/completions',
    ])
    expect(JSON.stringify(JSON.parse(wire[1].body))).toBe(
      JSON.stringify(JSON.parse(wire[0].body)).replace('"detail":"low"', '"detail":"high"'),
    )
    expect(JSON.parse(wire[0].body)).toMatchObject({
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'food_analysis', strict: true },
      },
    })
  })

  it('mede troca, item extra e falso positivo sem duplicar correspondências', () => {
    const rice = { ...food, name: 'Arroz', id: '1', uncertain: false }
    expect(score(photo.expected, { items: [rice], outcome: 'food' })).toMatchObject({
      omissions: 1,
      extras: 1,
      photosWithSuspectedSwap: true,
      weightErrors: [],
    })
    expect(score([], { items: [rice], outcome: 'food' }).falseAcceptance).toBe(true)
    expect(
      score([{ names: ['Arroz', 'Feijão carioca'] }, { names: ['Arroz'] }], {
        items: [rice, { ...rice, name: food.name }],
        outcome: 'food',
      }).matches,
    ).toBe(2)
    expect(
      score([{ names: ['Arroz'] }], {
        items: [rice, rice],
        outcome: 'food',
      }),
    ).toMatchObject({ matches: 1, extras: 1 })
  })

  it('separa resposta inválida de rejeição visual e mantém o primeiro resultado diante de falha', async () => {
    const uncertain = {
      ...food,
      confidence: 0.3,
      alternatives: [{ name: 'Lentilha', calories: 90, protein: 5, carbs: 16, fat: 1, fiber: 3 }],
    }
    let calls = 0
    const [result] = await evaluatePhotos([photo], async () => {
      calls++
      return calls === 1 ? completion([uncertain]) : completion([{ ...food, weightGrams: 0 }])
    })
    expect(result.high.score).toMatchObject({
      technicalError: true,
      omissions: 0,
      falseRejection: false,
    })
    expect(result.adaptiveSimulation).toMatchObject({
      calls: 2,
      outcome: 'food',
      score: { matches: 1 },
    })
  })

  it('recusa o lote antes de ler as fotos quando excede o limite de chamadas', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scanner-eval-'))
    try {
      const manifest = join(dir, 'manifest.json')
      const { image: _, ...entry } = photo
      await writeFile(manifest, JSON.stringify([entry]))
      await expect(loadPhotos(manifest, 1)).rejects.toThrow('limite explícito')
      await writeFile(join(dir, entry.file), 'a')
      await expect(loadPhotos(manifest, 2)).resolves.toEqual([photo])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
