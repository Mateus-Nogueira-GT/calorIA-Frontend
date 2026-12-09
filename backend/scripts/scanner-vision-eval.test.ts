import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpenAI from 'openai'
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'
import { describe, expect, it } from 'vitest'
import {
  VISION_SYSTEM_PROMPT,
  VISION_SYSTEM_PROMPT_V4,
} from '../src/modules/scanner/scanner.prompt.js'
import { __resetReferenceFoodsCache } from '../src/modules/scanner/scanner.reference.js'
import { env } from '../src/shared/env.js'
import {
  detailVariant,
  evaluatePhotos,
  loadPhotos,
  loadReferenceRows,
  manifestSchema,
  parseGroup,
  parseVariants,
  score,
  summarizeResults,
} from './scanner-vision-eval.js'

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
const lowHigh = [detailVariant('low'), detailVariant('high')]
const completion = (items: unknown[], isFood = true) => ({
  model: 'provider-model',
  provider: 'test',
  usage: { total_tokens: 120, cost: 0.001 },
  choices: [
    { finish_reason: 'stop', message: { content: JSON.stringify({ items, is_food: isFood }) } },
  ],
})

describe('avaliação do scanner', () => {
  it('envia a mesma foto e contrato com detalhe diferente e mede a recuperação adaptativa', async () => {
    const requests: unknown[] = []
    const results = await evaluatePhotos(
      [photo],
      async (params) => {
        requests.push(params)
        const userMessage = params.messages.find(({ role }) => role === 'user')
        const parts = userMessage?.content
        if (!Array.isArray(parts)) throw new Error('Mensagem sem imagem')
        const part = parts.find((value) => value.type === 'image_url')
        if (!part || part.type !== 'image_url') throw new Error('Imagem ausente')
        return part.image_url.detail === 'low' ? completion([], false) : completion([food])
      },
      lowHigh,
    )

    expect(requests).toHaveLength(2)
    const [low, high] = requests.map((request) => JSON.stringify(request))
    expect(low).toContain(photo.image)
    expect(high).toBe(low.replace('"detail":"low"', '"detail":"high"'))
    expect(results[0].attempts.low.score).toMatchObject({ falseRejection: true, omissions: 1 })
    expect(results[0].attempts.high.score).toMatchObject({ matches: 1, weightErrors: [20] })
    expect(results[0].adaptiveSimulation).toMatchObject({ calls: 2, tokens: 240, costUsd: 0.002 })
    expect(summarizeResults(results)).toMatchObject({
      holdout: {
        variants: { high: { precision: 1, recall: 1, weightMeanAbsoluteErrorGrams: 20 } },
      },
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
      const [result] = await evaluatePhotos(
        [photo],
        (params) => client.beta.chat.completions.parse(params),
        lowHigh,
      )
      expect(result.attempts.low.outcome).toBe('not_food')
      expect(result.attempts.high.score.matches).toBe(1)
      expect(result.attempts.high).toMatchObject({ provider: 'test', tokens: 120, costUsd: 0.001 })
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
    const [result] = await evaluatePhotos(
      [photo],
      async () => {
        calls++
        return calls === 1 ? completion([uncertain]) : completion([{ ...food, weightGrams: 0 }])
      },
      lowHigh,
    )
    expect(result.attempts.high.score).toMatchObject({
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
      await expect(loadPhotos(manifest, 1, 2)).rejects.toThrow('limite explícito')
      await writeFile(join(dir, entry.file), 'a')
      await expect(loadPhotos(manifest, 2, 2)).resolves.toEqual([photo])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('loadPhotos filtra por grupo ANTES do limite de chamadas', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scanner-eval-'))
    try {
      const manifest = join(dir, 'manifest.json')
      const { image: _, ...entry } = photo
      const dev = { ...entry, id: 'dev', file: 'dev.jpg', group: 'development' }
      await writeFile(manifest, JSON.stringify([entry, dev, { ...dev, id: 'dev2' }]))
      await writeFile(join(dir, 'fixture.jpg'), 'a')
      await writeFile(join(dir, 'dev.jpg'), 'a')
      // 3 casos x 1 variante > 1, mas só 1 holdout cabe no limite.
      await expect(loadPhotos(manifest, 1, 1)).rejects.toThrow('limite explícito')
      const holdout = await loadPhotos(manifest, 1, 1, 'holdout')
      expect(holdout.map(({ id }) => id)).toEqual(['pf'])
      const development = await loadPhotos(manifest, 2, 1, 'development')
      expect(development.map(({ id }) => id)).toEqual(['dev', 'dev2'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('parseGroup: ausente = todos; desconhecido lança', () => {
    expect(parseGroup(undefined)).toBeUndefined()
    expect(parseGroup('')).toBeUndefined()
    expect(parseGroup('development')).toBe('development')
    expect(parseGroup('holdout')).toBe('holdout')
    expect(() => parseGroup('dev')).toThrow()
  })

  it('score calcula erro percentual de peso e kcal', () => {
    const predicted = {
      ...food,
      id: '1',
      uncertain: false,
      name: 'Arroz',
      weightGrams: 150,
      calories: 360,
    }
    const result = score([{ names: ['Arroz'], weightGrams: 200, calories: 300 }], {
      items: [predicted],
      outcome: 'food',
    })
    expect(result.weightPercentErrors).toEqual([25])
    expect(result.caloriesPercentErrors).toEqual([20])
    const unlabeled = score([{ names: ['Arroz'] }], { items: [predicted], outcome: 'food' })
    expect(unlabeled.weightPercentErrors).toEqual([])
    expect(unlabeled.caloriesPercentErrors).toEqual([])
  })

  it('manifesto sem calories continua válido', () => {
    const base = { id: 'a', file: 'a.jpg', group: 'development', category: 'x' }
    expect(
      manifestSchema.safeParse([{ ...base, expected: [{ names: ['Arroz'], weightGrams: 10 }] }])
        .success,
    ).toBe(true)
    expect(
      manifestSchema.safeParse([{ ...base, expected: [{ names: ['Arroz'], calories: 100 }] }])
        .success,
    ).toBe(true)
    expect(
      manifestSchema.safeParse([{ ...base, expected: [{ names: ['Arroz'], calories: 0 }] }])
        .success,
    ).toBe(false)
  })

  it('relatório: predicted inclui calories', async () => {
    const [result] = await evaluatePhotos([photo], async () => completion([food]), [
      detailVariant('high'),
    ])
    expect(result.attempts.high.predicted).toEqual([
      { name: food.name.trim(), weightGrams: 80, calories: 90 },
    ])
  })

  it('evaluatePhotos com uma variante faz 1 chamada por foto', async () => {
    let calls = 0
    const results = await evaluatePhotos(
      [photo, { ...photo, id: 'p2' }],
      async () => {
        calls++
        return completion([food])
      },
      [detailVariant('high')],
    )
    expect(calls).toBe(2)
    expect(Object.keys(results[0].attempts)).toEqual(['high'])
    expect(summarizeResults(results).holdout.variants.high.photos).toBe(2)
  })

  it('adaptiveSimulation ausente quando as variantes não são low e high', async () => {
    const results = await evaluatePhotos([photo], async () => completion([food]), [
      detailVariant('high'),
    ])
    expect(results[0]).not.toHaveProperty('adaptiveSimulation')
    expect(summarizeResults(results).holdout).not.toHaveProperty('adaptiveSimulation')
  })

  it('variantes rodam em ordem rotativa e nomes duplicados são recusados', async () => {
    const order: string[] = []
    const mk = (name: string) => ({
      name,
      apply: (params: ChatCompletionCreateParamsNonStreaming) => {
        order.push(name)
        return params
      },
    })
    await evaluatePhotos([photo, { ...photo, id: 'p2' }], async () => completion([food]), [
      mk('a'),
      mk('b'),
    ])
    expect(order).toEqual(['a', 'b', 'b', 'a'])
    await expect(
      evaluatePhotos([photo], async () => completion([food]), [mk('a'), mk('a')]),
    ).rejects.toThrow()
  })
})

describe('variantes de prompt e raciocínio', () => {
  const capture = async (name: string, answer: unknown = completion([food])) => {
    const requests: ChatCompletionCreateParamsNonStreaming[] = []
    const results = await evaluatePhotos(
      [photo],
      async (params) => {
        requests.push(params)
        return answer
      },
      parseVariants(name),
    )
    return { request: requests[0], results }
  }
  const systemMessages = (request: ChatCompletionCreateParamsNonStreaming) =>
    request.messages.filter(({ role }) => role === 'system')

  it('variante v4-medium envia prompt v4, reasoning medium e max_tokens 8000', async () => {
    const previous = env.OPENAI_VISION_DETAIL
    env.OPENAI_VISION_DETAIL = 'low'
    try {
      const { request } = await capture('v4-medium')
      expect(systemMessages(request)).toEqual([
        { role: 'system', content: VISION_SYSTEM_PROMPT_V4 },
      ])
      expect(request.reasoning_effort).toBe('medium')
      expect(request.max_tokens).toBe(8000)
      expect(JSON.stringify(request.response_format)).toContain('scaleReference')
      expect(JSON.stringify(request)).toContain('"detail":"low"')
    } finally {
      env.OPENAI_VISION_DETAIL = previous
    }
  })

  it('v4-low envia prompt v4 com reasoning low e max_tokens 4000', async () => {
    const { request } = await capture('v4-low')
    expect(systemMessages(request)).toEqual([{ role: 'system', content: VISION_SYSTEM_PROMPT_V4 }])
    expect(request.reasoning_effort).toBe('low')
    expect(request.max_tokens).toBe(4000)
    expect(JSON.stringify(request.response_format)).toContain('scaleReference')
  })

  it('v3-low envia o mesmo que a produção envia com o padrão', async () => {
    const { request } = await capture('v3-low')
    expect(systemMessages(request)).toEqual([{ role: 'system', content: VISION_SYSTEM_PROMPT }])
    expect(request.reasoning_effort).toBe('low')
    expect(request.max_tokens).toBe(4000)
    expect(JSON.stringify(request.response_format)).not.toContain('scaleReference')
  })

  it('resposta v4 com scaleReference passa pelo analyzePhoto como comida (leitura v3 e v4)', async () => {
    const previous = env.OPENAI_VISION_PROMPT
    try {
      for (const readPrompt of ['v3', 'v4'] as const) {
        env.OPENAI_VISION_PROMPT = readPrompt
        const { results } = await capture(
          'v4-medium',
          completion([{ ...food, scaleReference: 'prato' }]),
        )
        const attempt = results[0].attempts['v4-medium']
        expect(attempt.outcome).toBe('food')
        expect(attempt.predicted).toHaveLength(1)
      }
    } finally {
      env.OPENAI_VISION_PROMPT = previous
    }
  })

  it('recusa requisição sem exatamente uma mensagem de sistema', () => {
    const [variant] = parseVariants('v4-low')
    expect(() =>
      variant.apply({ model: 'm', messages: [{ role: 'user', content: 'x' }] }),
    ).toThrow()
  })
})

describe('parseVariants', () => {
  it('aceita v3-low, v4-low e v4-medium e recusa nomes desconhecidos', () => {
    expect(parseVariants('v3-low,v4-low,v4-medium').map(({ name }) => name)).toEqual([
      'v3-low',
      'v4-low',
      'v4-medium',
    ])
    expect(() => parseVariants('v4-high')).toThrow()
    expect(() => parseVariants('v4-low,v4-low')).toThrow()
  })
  it('padrão low,high para ausente ou vazio', () => {
    expect(parseVariants().map(({ name }) => name)).toEqual(['low', 'high'])
    expect(parseVariants(undefined).map(({ name }) => name)).toEqual(['low', 'high'])
    expect(parseVariants('').map(({ name }) => name)).toEqual(['low', 'high'])
  })
  it('apara espaços', () => {
    expect(parseVariants(' high , low ').map(({ name }) => name)).toEqual(['high', 'low'])
  })
  it('vírgula final (nome vazio) lança', () => {
    expect(() => parseVariants('high,')).toThrow()
  })
  it('duplicadas e desconhecidas lançam', () => {
    expect(() => parseVariants('low,low')).toThrow()
    expect(() => parseVariants('medium')).toThrow()
  })
})

describe('SCANNER_EVAL_REFERENCE', () => {
  const rows = [
    {
      scanner_key: 'arroz_branco_cozido',
      name: 'Arroz branco cozido',
      calories: '128',
      protein_g: '2.5',
      carbs_g: 28.1,
      fat_g: '0.2',
      fiber_g: '1.6',
      serving_label: 'colher de servir',
      serving_size_g: '45',
    },
  ]
  const rice = {
    ...food,
    name: 'Arroz',
    weightGrams: 250,
    calories: 500,
    protein: 10,
    carbs: 110,
    fat: 2,
    referenceKey: 'arroz_branco_cozido',
  }
  const withPrompt = async (prompt: 'v3' | 'v4', run: () => Promise<void>) => {
    const previous = env.OPENAI_VISION_PROMPT
    env.OPENAI_VISION_PROMPT = prompt
    __resetReferenceFoodsCache()
    try {
      await run()
    } finally {
      env.OPENAI_VISION_PROMPT = previous
    }
  }

  it('com SCANNER_EVAL_REFERENCE o item com chave usa a tabela', async () => {
    await withPrompt('v4', async () => {
      const requests: ChatCompletionCreateParamsNonStreaming[] = []
      const results = await evaluatePhotos(
        [photo],
        async (params) => {
          requests.push(params)
          return completion([rice])
        },
        parseVariants('v4-low'),
        rows,
      )
      const attempt = results[0].attempts['v4-low']
      expect(attempt.predicted[0]).toMatchObject({ calories: 320 })
      expect(attempt.score).toMatchObject({ tableItems: 1, predictedItems: 1 })
      const system = requests[0].messages.find(({ role }) => role === 'system')
      expect(String(system?.content)).toContain('arroz_branco_cozido — Arroz branco cozido')
      expect(JSON.stringify(requests[0].response_format)).toContain('referenceKey')
      expect(summarizeResults(results).holdout.variants['v4-low'].tableItemFraction).toBe(1)
    })
  })

  it('sem SCANNER_EVAL_REFERENCE nada muda', async () => {
    await withPrompt('v4', async () => {
      const requests: ChatCompletionCreateParamsNonStreaming[] = []
      const results = await evaluatePhotos(
        [photo],
        async (params) => {
          requests.push(params)
          return completion([rice])
        },
        parseVariants('v4-low'),
      )
      const attempt = results[0].attempts['v4-low']
      expect(attempt.predicted[0]).toMatchObject({ calories: 500 })
      expect(attempt.score.tableItems).toBe(0)
      expect(JSON.stringify(requests[0])).not.toContain('referenceKey')
      expect(requests[0].messages.find(({ role }) => role === 'system')?.content).toBe(
        VISION_SYSTEM_PROMPT_V4,
      )
    })
  })

  it('exige OPENAI_VISION_PROMPT=v4 quando há referência', async () => {
    await withPrompt('v3', async () => {
      await expect(
        evaluatePhotos([photo], async () => completion([rice]), parseVariants('v4-low'), rows),
      ).rejects.toThrow()
    })
  })

  it('loadReferenceRows valida o JSON antes de qualquer chamada', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ref-'))
    try {
      const good = join(dir, 'good.json')
      const bad = join(dir, 'bad.json')
      await writeFile(good, JSON.stringify(rows))
      await writeFile(bad, JSON.stringify([{ ...rows[0], calories: 'abc' }]))
      await expect(loadReferenceRows(good)).resolves.toHaveLength(1)
      await expect(loadReferenceRows(bad)).rejects.toThrow()
      await expect(loadReferenceRows(join(dir, 'missing.json'))).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true })
    }
  })
})
