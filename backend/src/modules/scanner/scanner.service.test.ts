import { createHash } from 'node:crypto'
import { APIError, LengthFinishReasonError } from 'openai/error.js'
import { zodResponseFormat } from 'openai/helpers/zod.js'
import { parseChatCompletion } from 'openai/lib/parser.js'
import { describe, expect, it, vi } from 'vitest'
import { env, envSchema } from '../../shared/env.js'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import {
  SCANNER_ANALYSIS_VERSION,
  SCANNER_ANALYSIS_VERSION_V4,
  VISION_SYSTEM_PROMPT,
  VISION_SYSTEM_PROMPT_V4,
} from './scanner.prompt.js'
import { visionAnalysisReadSchemaV4, visionAnalysisSchema } from './scanner.schemas.js'
import { analyzePhoto, scannerCacheVersion } from './scanner.service.js'

const USER = '11111111-1111-1111-1111-111111111111'
const IMG = 'data:image/jpeg;base64,AAAA'
const analysis = {
  is_food: true,
  items: [
    {
      weightGrams: 400,
      name: 'Arroz e feijão',
      calories: 500,
      protein: 20,
      carbs: 80,
      fat: 8,
      fiber: 7,
      confidence: 0.4,
    },
  ],
}

describe('analyzePhoto — guardrails e cache (OP3)', () => {
  it('sem cache: chama a IA, devolve uncertain e grava no cache', async () => {
    const { fastify, openaiCalls, calls } = fakeFastify([], {
      parse: async () => ({ choices: [{ message: { parsed: analysis } }], usage: null }),
    })

    const r = await analyzePhoto(fastify, IMG, USER)

    expect(openaiCalls).toHaveLength(1)
    expect(r.items[0].uncertain).toBe(true)
    expect(r.items[0].name).toBe('Arroz e feijão')
    expect(calls.some((c) => c.sql.includes('INSERT INTO scan_cache'))).toBe(true)
  })

  it('pede detalhe alto por padrão e permite voltar a low pela configuração', async () => {
    expect(envSchema.parse({ ...process.env, OPENAI_VISION_DETAIL: '' }).OPENAI_VISION_DETAIL).toBe(
      'high',
    )
    expect(envSchema.safeParse({ ...process.env, OPENAI_VISION_DETAIL: 'auto' }).success).toBe(
      false,
    )

    const previousDetail = env.OPENAI_VISION_DETAIL
    try {
      for (const detail of ['high', 'low'] as const) {
        env.OPENAI_VISION_DETAIL = detail
        const { fastify, openaiCalls } = fakeFastify([], {
          parse: async () => ({ choices: [{ message: { parsed: analysis } }] }),
        })
        await analyzePhoto(fastify, IMG, null)
        expect(openaiCalls).toHaveLength(1)
        expect(openaiCalls[0].params).toMatchObject({
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'user',
              content: expect.arrayContaining([
                { type: 'image_url', image_url: { url: IMG, detail } },
              ]),
            }),
          ]),
        })
      }
    } finally {
      env.OPENAI_VISION_DETAIL = previousDetail
    }
  })

  it('reanálise em high ignora a rejeição antiga de low e grava com a nova chave', async () => {
    const previousDetail = env.OPENAI_VISION_DETAIL
    const legacyHash = createHash('sha256')
      .update(`${SCANNER_ANALYSIS_VERSION}:${IMG}`)
      .digest('hex')
    const fake = fakeFastify(
      [
        [
          'FROM scan_cache',
          () =>
            fake.calls.at(-1)?.params[0] === legacyHash
              ? [{ result: { version: 2, notFood: true } }]
              : [],
        ],
      ],
      {
        parse: async () => ({ choices: [{ message: { parsed: analysis } }] }),
      },
    )

    try {
      env.OPENAI_VISION_DETAIL = 'high'
      await expect(analyzePhoto(fake.fastify, IMG, USER)).resolves.toMatchObject({
        items: [{ name: 'Arroz e feijão' }],
      })
      expect(fake.openaiCalls).toHaveLength(1)
      const highLookup = fake.calls.find((call) => call.sql.includes('FROM scan_cache'))
      const highWrite = fake.calls.find((call) => call.sql.includes('INSERT INTO scan_cache'))
      expect(highLookup?.params[0]).not.toBe(legacyHash)
      expect(highWrite?.params[0]).toBe(highLookup?.params[0])

      env.OPENAI_VISION_DETAIL = 'low'
      await expect(analyzePhoto(fake.fastify, IMG, USER)).rejects.toMatchObject({
        code: 'NOT_FOOD',
      })
      expect(fake.openaiCalls).toHaveLength(1)
    } finally {
      env.OPENAI_VISION_DETAIL = previousDetail
    }
  })

  it('com cache (24h): devolve o resultado guardado SEM chamar a IA', async () => {
    const cached = {
      version: 2,
      notFood: false,
      items: [
        {
          weightGrams: 100,
          fiber: null,
          name: 'Banana',
          calories: 90,
          protein: 1,
          carbs: 23,
          fat: 0,
          confidence: 0.9,
          uncertain: false,
        },
      ],
    }
    const { fastify, openaiCalls } = fakeFastify([['FROM scan_cache', [{ result: cached }]]], {
      parse: async () => {
        throw new Error('não deveria chamar')
      },
    })

    const r = await analyzePhoto(fastify, IMG, USER)

    expect(openaiCalls).toHaveLength(0)
    expect(r.items[0].name).toBe('Banana')
    expect(r.items[0].id).toBeTruthy()
  })

  it('cache de "não é comida" também evita a chamada', async () => {
    const { fastify, openaiCalls } = fakeFastify(
      [['FROM scan_cache', [{ result: { version: 2, notFood: true } }]]],
      {
        parse: async () => {
          throw new Error('não deveria chamar')
        },
      },
    )
    await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'NOT_FOOD' })
    expect(openaiCalls).toHaveLength(0)
  })

  it('falha ao ler o cache: segue sem cache (fail-open) e chama a IA normalmente', async () => {
    const { fastify, openaiCalls } = fakeFastify(
      [['FROM scan_cache', new Error('tabela scan_cache fora do ar')]],
      { parse: async () => ({ choices: [{ message: { parsed: analysis } }], usage: null }) },
    )

    const r = await analyzePhoto(fastify, IMG, USER)

    expect(openaiCalls).toHaveLength(1)
    expect(r.items[0].name).toBe('Arroz e feijão')
  })

  it('falha ao gravar o cache: a request ainda retorna com sucesso (best-effort)', async () => {
    const { fastify, logs } = fakeFastify([['INSERT INTO scan_cache', new Error('disco cheio')]], {
      parse: async () => ({ choices: [{ message: { parsed: analysis } }], usage: null }),
    })

    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].name).toBe('Arroz e feijão')

    // A gravação do cache não é aguardada (fire-and-forget); damos um tick
    // para a rejeição ser tratada antes do teste terminar — mesmo padrão de
    // src/shared/ai-usage.test.ts para logAiUsage.
    await new Promise((resolve) => setImmediate(resolve))
    expect(logs.some((l) => l.level === 'warn')).toBe(true)
  })

  it('registra a etapa e o status do provedor sem gravar a imagem ou o erro bruto', async () => {
    const { fastify } = fakeFastify([], {
      parse: async () => {
        throw new APIError(429, { image: IMG, secret: 'fixture-token' }, IMG, undefined)
      },
    })
    const logError = vi.spyOn(fastify.log, 'error')
    await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'VISION_ERROR' })
    expect(logError).toHaveBeenCalledWith(
      { stage: 'provider', upstreamStatus: 429 },
      'Erro ao analisar foto via Vision',
    )
    const logged = JSON.stringify(logError.mock.calls)
    expect(logged).not.toContain(IMG)
    expect(logged).not.toContain('fixture-token')
  })

  it('distingue erro de validação da resposta sem gravar seu conteúdo', async () => {
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [{ message: { parsed: { is_food: true, items: [{ name: IMG }] } } }],
      }),
    })
    const logError = vi.spyOn(fastify.log, 'error')
    await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'VISION_ERROR' })
    expect(logError).toHaveBeenCalledWith(
      { stage: 'response', upstreamStatus: null },
      'Erro ao analisar foto via Vision',
    )
    expect(JSON.stringify(logError.mock.calls)).not.toContain(IMG)
  })

  it('devolve a fibra estimada pela IA', async () => {
    const { fastify } = fakeFastify([], {
      parse: async () => ({ choices: [{ message: { parsed: analysis } }], usage: null }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].fiber).toBe(7)
  })

  it('cache atual preserva fibra desconhecida e peso', async () => {
    const cached = {
      version: 2,
      notFood: false,
      items: [
        {
          weightGrams: 100,
          fiber: null,
          name: 'Banana',
          calories: 90,
          protein: 1,
          carbs: 23,
          fat: 0,
          confidence: 0.9,
          uncertain: false,
        },
      ],
    }
    const { fastify } = fakeFastify([['FROM scan_cache', [{ result: cached }]]])
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].fiber).toBeNull()
  })
})

describe('scanner por alimento e peso', () => {
  it('PF devolve arroz e frango separados com os respectivos pesos e macros', async () => {
    const items = [
      {
        name: 'Arroz',
        weightGrams: 200,
        calories: 260,
        protein: 5,
        carbs: 56,
        fat: 1,
        fiber: 2,
        confidence: 0.8,
      },
      {
        name: 'Frango',
        weightGrams: 200,
        calories: 330,
        protein: 62,
        carbs: 0,
        fat: 7,
        fiber: 0,
        confidence: 0.8,
      },
    ]
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [{ message: { parsed: { is_food: true, items } } }],
        usage: null,
      }),
    })
    const result = await analyzePhoto(fastify, IMG, USER)
    expect(result.items).toHaveLength(2)
    expect(result.items[0]).toMatchObject(items[0])
    expect(result.items[1]).toMatchObject(items[1])
  })
})

describe('contrato e limites do scanner por porção', () => {
  const food = {
    name: 'Arroz de panela',
    weightGrams: 3000,
    calories: 6000,
    protein: 200,
    carbs: 1000,
    fat: 133,
    fiber: 30,
    confidence: 0.58,
  }
  const provider = (parsed: unknown) => ({
    parse: async () => ({ choices: [{ message: { parsed } }], usage: null }),
  })

  it('panela inteira conserva peso e energia acima do teto de uma porção', async () => {
    const { fastify } = fakeFastify([], provider({ is_food: true, items: [food] }))
    const result = await analyzePhoto(fastify, IMG, USER)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ name: food.name, weightGrams: 3000, calories: 6000 })
  })
  it.each([0, -1, Number.POSITIVE_INFINITY, 100001])(
    'peso inválido %s produz erro recuperável',
    async (weightGrams) => {
      const { fastify } = fakeFastify(
        [],
        provider({ is_food: true, items: [{ ...food, weightGrams }] }),
      )
      await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'VISION_ERROR' })
    },
  )
  it('não aceita análise vazia como refeição', async () => {
    const { fastify } = fakeFastify([], provider({ is_food: true, items: [] }))
    await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'VISION_ERROR' })
  })
  it('sem comida mantém NOT_FOOD e cache negativo', async () => {
    const { fastify, calls } = fakeFastify([], provider({ is_food: false, items: [] }))
    await expect(analyzePhoto(fastify, IMG, USER)).rejects.toMatchObject({ code: 'NOT_FOOD' })
    expect(calls.find((c) => c.sql.includes('INSERT INTO scan_cache'))?.params[1]).toContain(
      '"notFood":true',
    )
  })
  it('cache agregado antigo é ignorado e substituído por itens com peso', async () => {
    const { fastify, openaiCalls } = fakeFastify(
      [
        [
          'FROM scan_cache',
          [{ result: { notFood: false, item: { ...food, weightGrams: undefined } } }],
        ],
      ],
      provider({ is_food: true, items: [food] }),
    )
    const result = await analyzePhoto(fastify, IMG, USER)
    expect(openaiCalls).toHaveLength(1)
    expect(result.items[0].weightGrams).toBe(3000)
  })
  it('cache novo retorna vários alimentos com IDs novos sem chamar provedor', async () => {
    const cached = {
      version: 2,
      notFood: false,
      items: [
        { ...food, uncertain: false },
        { ...food, name: 'Salada', uncertain: false },
      ],
    }
    const { fastify, openaiCalls } = fakeFastify([['FROM scan_cache', [{ result: cached }]]])
    const first = await analyzePhoto(fastify, IMG, USER)
    const second = await analyzePhoto(fastify, IMG, USER)
    expect(openaiCalls).toHaveLength(0)
    expect(first.items).toHaveLength(2)
    expect(first.items[0].id).not.toBe(first.items[1].id)
    expect(first.items[0].id).not.toBe(second.items[0].id)
  })
})

describe('alternativas quando o alimento é ambíguo (05/11, S1)', () => {
  const pork = {
    name: 'Carne suína grelhada',
    weightGrams: 180,
    calories: 420,
    protein: 38,
    carbs: 0,
    fat: 29,
    fiber: 0,
    confidence: 0.45,
  }
  const salmon = {
    name: 'Salmão grelhado',
    calories: 376,
    protein: 40,
    carbs: 0,
    fat: 24,
    fiber: 0,
  }

  it('devolve as alternativas válidas e descarta a absurda', async () => {
    const absurd = { name: 'Lixo', calories: 999_999, protein: 999, carbs: 0, fat: 0, fiber: 0 }
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [
          {
            message: {
              parsed: { is_food: true, items: [{ ...pork, alternatives: [salmon, absurd] }] },
            },
          },
        ],
        usage: null,
      }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives).toEqual([
      { name: 'Salmão grelhado', calories: 376, protein: 40, carbs: 0, fat: 24, fiber: 0 },
    ])
  })

  it('alternativa com macros pesando mais que o item é descartada', async () => {
    const heavy = { ...salmon, name: 'Pesado', protein: 150, fat: 60, calories: 1140 }
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [
          { message: { parsed: { is_food: true, items: [{ ...pork, alternatives: [heavy] }] } } },
        ],
        usage: null,
      }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives).toEqual([])
  })

  it('sem alternativas (ou resposta antiga sem o campo) → lista vazia', async () => {
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [{ message: { parsed: { is_food: true, items: [pork] } } }],
        usage: null,
      }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives).toEqual([])
  })

  it('o cache guarda as alternativas e o prompt pede identidade, não só quantidade', async () => {
    const { VISION_SYSTEM_PROMPT, SCANNER_ANALYSIS_VERSION } = await import('./scanner.prompt.js')
    expect(SCANNER_ANALYSIS_VERSION).toBe('items-weight-alt-v3')
    expect(VISION_SYSTEM_PROMPT).toMatch(/alternatives/)
    expect(VISION_SYSTEM_PROMPT).toMatch(/salmão/i)
    const { fastify, calls } = fakeFastify([], {
      parse: async () => ({
        choices: [
          { message: { parsed: { is_food: true, items: [{ ...pork, alternatives: [salmon] }] } } },
        ],
        usage: null,
      }),
    })
    await analyzePhoto(fastify, IMG, USER)
    const write = calls.find((c) => c.sql.includes('INSERT INTO scan_cache'))
    expect(String(write?.params[1])).toContain('Salmão grelhado')
  })
})

describe('alternativas fora do formato não derrubam a análise (C8)', () => {
  const rice = {
    name: 'Arroz branco',
    weightGrams: 200,
    calories: 260,
    protein: 5,
    carbs: 56,
    fat: 1,
    fiber: 2,
    confidence: 0.45,
  }
  const alt = (name: string) => ({ name, calories: 250, protein: 6, carbs: 52, fat: 2, fiber: 4 })
  const raw = {
    is_food: true,
    items: [{ ...rice, alternatives: [alt(''), alt('Arroz integral'), alt('Quinoa')] }],
  }

  it('com o resultado já lido: descarta a de nome vazio e fica com até 2', async () => {
    const { fastify } = fakeFastify([], {
      parse: async () => ({ choices: [{ message: { parsed: raw } }], usage: null }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives?.map((a) => a.name)).toEqual(['Arroz integral', 'Quinoa'])
  })

  it('3 alternativas válidas: corta para 2; inválidas por tipo também saem', async () => {
    const items = [
      {
        ...rice,
        alternatives: [alt('A'), { ...alt('B'), calories: 'muito' }, alt('C'), alt('D')],
      },
    ]
    const { fastify } = fakeFastify([], {
      parse: async () => ({
        choices: [{ message: { parsed: { is_food: true, items } } }],
        usage: null,
      }),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives?.map((a) => a.name)).toEqual(['A', 'C'])
  })

  it('pelo caminho do SDK: o JSON do modelo é lido pelo schema tolerante, e o schema enviado não muda', async () => {
    const { fastify, openaiCalls } = fakeFastify([], {
      // Mesmo código do SDK em completions.parse: aplica o response_format à resposta.
      parse: async (params) =>
        parseChatCompletion(
          {
            id: 'c',
            object: 'chat.completion',
            created: 0,
            model: 'm',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                logprobs: null,
                message: { role: 'assistant', content: JSON.stringify(raw), refusal: null },
              },
            ],
          },
          params as Parameters<typeof parseChatCompletion>[1],
        ),
    })
    const r = await analyzePhoto(fastify, IMG, USER)
    expect(r.items[0].alternatives?.map((a) => a.name)).toEqual(['Arroz integral', 'Quinoa'])
    const sent = openaiCalls[0].params.response_format as Record<string, unknown>
    expect(JSON.parse(JSON.stringify(sent))).toEqual(
      JSON.parse(JSON.stringify(zodResponseFormat(visionAnalysisSchema, 'food_analysis'))),
    )
  })
})

describe('configuração de prompt e raciocínio da visão', () => {
  it('env: padrões v3/low, vazio vale ausente e valores inválidos falham', () => {
    const base = { ...process.env, OPENAI_VISION_PROMPT: '', OPENAI_VISION_REASONING_EFFORT: '' }
    const parsed = envSchema.parse(base)
    expect(parsed.OPENAI_VISION_PROMPT).toBe('v3')
    expect(parsed.OPENAI_VISION_REASONING_EFFORT).toBe('low')
    expect(envSchema.safeParse({ ...base, OPENAI_VISION_PROMPT: 'v5' }).success).toBe(false)
    expect(envSchema.safeParse({ ...base, OPENAI_VISION_REASONING_EFFORT: 'max' }).success).toBe(
      false,
    )
  })

  it('v3 + low mantém exatamente as chaves legadas', () => {
    expect(scannerCacheVersion('v3', 'low', 'low')).toBe('items-weight-alt-v3')
    expect(scannerCacheVersion('v3', 'high', 'low')).toBe('items-weight-alt-v3:high')
  })

  it('v3 com outro esforço ganha sufixo e não colide com a chave legada', () => {
    expect(scannerCacheVersion('v3', 'high', 'medium')).toBe(
      'items-weight-alt-v3:high:effort-medium',
    )
    expect(scannerCacheVersion('v3', 'low', 'high')).toBe('items-weight-alt-v3:effort-high')
    expect(scannerCacheVersion('v3', 'high', 'medium')).not.toBe(
      scannerCacheVersion('v3', 'high', 'low'),
    )
  })

  it('v4 + high + medium difere de v4 + high + low', () => {
    expect(scannerCacheVersion('v4', 'high', 'medium')).toBe(
      `${SCANNER_ANALYSIS_VERSION_V4}:high:medium`,
    )
    expect(scannerCacheVersion('v4', 'high', 'medium')).not.toBe(
      scannerCacheVersion('v4', 'high', 'low'),
    )
  })

  it('as 12 combinações geram 12 chaves distintas', () => {
    const keys = new Set<string>()
    for (const p of ['v3', 'v4'] as const)
      for (const d of ['low', 'high'] as const)
        for (const e of ['low', 'medium', 'high'] as const) keys.add(scannerCacheVersion(p, d, e))
    expect(keys.size).toBe(12)
  })

  it('com os padrões, o hash consultado no cache é o legado', async () => {
    const fake = fakeFastify([], {
      parse: async () => ({ choices: [{ message: { parsed: analysis } }] }),
    })
    await analyzePhoto(fake.fastify, IMG, null)
    const lookup = fake.calls.find((c) => c.sql.includes('FROM scan_cache'))
    const legacy = createHash('sha256')
      .update(`${SCANNER_ANALYSIS_VERSION}:high:${IMG}`)
      .digest('hex')
    expect(lookup?.params[0]).toBe(legacy)
  })

  it('reasoning_effort e max_tokens seguem a configuração', async () => {
    const previous = env.OPENAI_VISION_REASONING_EFFORT
    try {
      for (const [effort, max] of [
        ['low', 4000],
        ['medium', 8000],
        ['high', 12000],
      ] as const) {
        env.OPENAI_VISION_REASONING_EFFORT = effort
        const { fastify, openaiCalls } = fakeFastify([], {
          parse: async () => ({ choices: [{ message: { parsed: analysis } }] }),
        })
        await analyzePhoto(fastify, IMG, null)
        expect(openaiCalls[0].params).toMatchObject({ reasoning_effort: effort, max_tokens: max })
      }
    } finally {
      env.OPENAI_VISION_REASONING_EFFORT = previous
    }
  })

  it('finish_reason length vira 502 VISION_ERROR (stage response) sem gravar cache', async () => {
    const parses = [
      async () => ({ choices: [{ finish_reason: 'length', message: { parsed: analysis } }] }),
      async () => {
        throw new LengthFinishReasonError()
      },
    ]
    for (const parse of parses) {
      const { fastify, calls } = fakeFastify([], { parse })
      const logError = vi.spyOn(fastify.log, 'error')
      await expect(analyzePhoto(fastify, IMG, null)).rejects.toMatchObject({
        statusCode: 502,
        code: 'VISION_ERROR',
      })
      expect(logError).toHaveBeenCalledWith(
        { stage: 'response', upstreamStatus: null },
        'Erro ao analisar foto via Vision',
      )
      expect(calls.some((c) => c.sql.includes('INSERT INTO scan_cache'))).toBe(false)
    }
  })
})

describe('prompt v4 e scaleReference', () => {
  const sentFormat = (params: unknown) =>
    (params as { response_format: { json_schema: { schema: Record<string, unknown> } } })
      .response_format.json_schema.schema
  const sentSystem = (params: unknown) =>
    (params as { messages: { role: string; content: string }[] }).messages[0]
  const v4Analysis = { ...analysis, scaleReference: 'prato' }

  it('v3 + low (padrões): prompt, schema, max_tokens e esforço idênticos aos atuais', async () => {
    const { fastify, openaiCalls } = fakeFastify([], {
      parse: async () => ({ choices: [{ message: { parsed: analysis } }] }),
    })
    await analyzePhoto(fastify, IMG, null)
    const params = openaiCalls[0].params as Record<string, unknown>
    expect(sentSystem(params)).toEqual({ role: 'system', content: VISION_SYSTEM_PROMPT })
    expect(params.response_format).toEqual(zodResponseFormat(visionAnalysisSchema, 'food_analysis'))
    expect(params.max_tokens).toBe(4000)
    expect(params.reasoning_effort).toBe('low')
    expect(JSON.stringify(sentFormat(params))).not.toContain('scaleReference')
  })

  it('v4 envia o schema com scaleReference (obrigatório) e o prompt v4', async () => {
    const previous = env.OPENAI_VISION_PROMPT
    try {
      env.OPENAI_VISION_PROMPT = 'v4'
      const { fastify, openaiCalls } = fakeFastify([], {
        parse: async () => ({ choices: [{ message: { parsed: v4Analysis } }] }),
      })
      await analyzePhoto(fastify, IMG, null)
      const schema = sentFormat(openaiCalls[0].params) as {
        properties: Record<string, unknown>
        required: string[]
      }
      expect(schema.properties.scaleReference).toBeDefined()
      expect(schema.required).toContain('scaleReference')
      expect(Object.keys(schema.properties)[0]).toBe('scaleReference')
      expect(JSON.stringify(schema.properties.scaleReference)).toContain('nenhuma')
      expect(sentSystem(openaiCalls[0].params).content).toBe(VISION_SYSTEM_PROMPT_V4)
    } finally {
      env.OPENAI_VISION_PROMPT = previous
    }
  })

  it('v4 + effort medium envia reasoning_effort medium, max_tokens 8000 e prompt v4', async () => {
    const previousPrompt = env.OPENAI_VISION_PROMPT
    const previousEffort = env.OPENAI_VISION_REASONING_EFFORT
    try {
      env.OPENAI_VISION_PROMPT = 'v4'
      env.OPENAI_VISION_REASONING_EFFORT = 'medium'
      const { fastify, openaiCalls } = fakeFastify([], {
        parse: async () => ({ choices: [{ message: { parsed: v4Analysis } }] }),
      })
      await analyzePhoto(fastify, IMG, null)
      const params = openaiCalls[0].params as Record<string, unknown>
      expect(params).toMatchObject({ reasoning_effort: 'medium', max_tokens: 8000 })
      expect(sentSystem(params).content).toBe(VISION_SYSTEM_PROMPT_V4)
    } finally {
      env.OPENAI_VISION_PROMPT = previousPrompt
      env.OPENAI_VISION_REASONING_EFFORT = previousEffort
    }
  })

  it('resposta v4 sem scaleReference ou com valor fora da lista é aceita', async () => {
    const previous = env.OPENAI_VISION_PROMPT
    try {
      env.OPENAI_VISION_PROMPT = 'v4'
      for (const parsed of [analysis, { ...analysis, scaleReference: 'mão' }]) {
        const { fastify } = fakeFastify([], {
          parse: async () => ({ choices: [{ message: { parsed } }] }),
        })
        const r = await analyzePhoto(fastify, IMG, null)
        expect(r.items[0].name).toBe('Arroz e feijão')
      }
    } finally {
      env.OPENAI_VISION_PROMPT = previous
    }
  })

  it('schema de leitura v4: ausente ou inválido vira nenhuma', () => {
    expect(visionAnalysisReadSchemaV4.parse(analysis).scaleReference).toBe('nenhuma')
    expect(
      visionAnalysisReadSchemaV4.parse({ ...analysis, scaleReference: 'mão' }).scaleReference,
    ).toBe('nenhuma')
    expect(
      visionAnalysisReadSchemaV4.parse({ ...analysis, scaleReference: 'copo' }).scaleReference,
    ).toBe('copo')
  })

  it('scaleReference não aparece na resposta nem no cache gravado', async () => {
    const previous = env.OPENAI_VISION_PROMPT
    try {
      env.OPENAI_VISION_PROMPT = 'v4'
      const { fastify, calls } = fakeFastify([], {
        parse: async () => ({ choices: [{ message: { parsed: v4Analysis } }] }),
      })
      const r = await analyzePhoto(fastify, IMG, null)
      expect(JSON.stringify(r)).not.toContain('scaleReference')
      const write = calls.find((c) => c.sql.includes('INSERT INTO scan_cache'))
      expect(write).toBeDefined()
      expect(JSON.stringify(write?.params)).not.toContain('scaleReference')
    } finally {
      env.OPENAI_VISION_PROMPT = previous
    }
  })
})
