import { describe, expect, it } from 'vitest'
import { envSchema } from '../../shared/env.js'
import { EXPO_RECEIPTS_URL, EXPO_SEND_URL, createExpoPushClient } from './push.client.js'

const required = {
  SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_ANON_KEY: 'a',
  SUPABASE_SERVICE_ROLE_KEY: 's',
  DATABASE_URL: 'postgres://localhost/x',
  OPENAI_API_KEY: 'k',
}

describe('env do push (padrões seguros)', () => {
  it('sem as variáveis (ou em branco): desligado, dry-run, todos, 500, sem segredo', () => {
    for (const blank of [
      {},
      {
        PUSH_REENGAGEMENT_ENABLED: '',
        PUSH_REENGAGEMENT_DRY_RUN: '',
        PUSH_REENGAGEMENT_ALLOWLIST: ' ',
        PUSH_TICK_MAX_SENDS: '',
        PUSH_TICK_MAX_LOOKBACK: '',
        CRON_SECRET: '',
        EXPO_ACCESS_TOKEN: '',
      },
    ]) {
      const env = envSchema.parse({ ...required, ...blank })
      expect(env.PUSH_REENGAGEMENT_ENABLED).toBe(false)
      expect(env.PUSH_REENGAGEMENT_DRY_RUN).toBe(true)
      expect(env.PUSH_REENGAGEMENT_ALLOWLIST).toBeNull()
      expect(env.PUSH_TICK_MAX_SENDS).toBe(500)
      expect(env.PUSH_TICK_MAX_LOOKBACK).toBe(30)
      expect(env.CRON_SECRET).toBeUndefined()
      expect(env.EXPO_ACCESS_TOKEN).toBeUndefined()
    }
  })

  it('allowlist vira lista de ids; flags e teto são lidos', () => {
    const env = envSchema.parse({
      ...required,
      PUSH_REENGAGEMENT_ENABLED: 'true',
      PUSH_REENGAGEMENT_DRY_RUN: 'false',
      PUSH_REENGAGEMENT_ALLOWLIST: ' a , b,,',
      PUSH_TICK_MAX_SENDS: '2',
    })
    expect(env.PUSH_REENGAGEMENT_ENABLED).toBe(true)
    expect(env.PUSH_REENGAGEMENT_DRY_RUN).toBe(false)
    expect(env.PUSH_REENGAGEMENT_ALLOWLIST).toEqual(['a', 'b'])
    expect(env.PUSH_TICK_MAX_SENDS).toBe(2)
  })
})

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = []
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) })
    return respond(url, init)
  }) as unknown as typeof fetch
  return { fn, calls }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const msg = (i: number) => ({
  to: `ExponentPushToken[${i}]`,
  title: 't',
  body: 'b',
  data: { kind: 'reengagement' },
  channelId: 'lembretes',
})

describe('cliente Expo', () => {
  it('envia o lote para a API de push e devolve os tickets na ordem', async () => {
    const f = fakeFetch(() =>
      json({
        data: [
          { status: 'ok', id: 't1' },
          { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
        ],
      }),
    )
    const client = createExpoPushClient({ fetch: f.fn })
    const tickets = await client.send([msg(1), msg(2)])
    expect(f.calls[0].url).toBe(EXPO_SEND_URL)
    expect(EXPO_SEND_URL).toBe('https://exp.host/--/api/v2/push/send')
    expect(f.calls[0].body).toEqual([msg(1), msg(2)])
    const headers = f.calls[0].init.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/json')
    expect(headers.authorization).toBeUndefined()
    expect(tickets).toEqual([
      { status: 'ok', id: 't1' },
      { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
    ])
    expect(f.calls[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it('com EXPO_ACCESS_TOKEN manda o bearer', async () => {
    const f = fakeFetch(() => json({ data: [{ status: 'ok', id: 't1' }] }))
    await createExpoPushClient({ fetch: f.fn, accessToken: 'tok' }).send([msg(1)])
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer tok')
  })

  it('recusa lote acima de 100 mensagens', async () => {
    const f = fakeFetch(() => json({ data: [] }))
    const many = Array.from({ length: 101 }, (_, i) => msg(i))
    await expect(createExpoPushClient({ fetch: f.fn }).send(many)).rejects.toThrow(/100/)
    expect(f.calls).toHaveLength(0)
  })

  it('erro HTTP ou resposta sem um ticket por mensagem → lança', async () => {
    const down = fakeFetch(() => json({ errors: [{ code: 'INTERNAL' }] }, 500))
    await expect(createExpoPushClient({ fetch: down.fn }).send([msg(1)])).rejects.toThrow()
    const short = fakeFetch(() => json({ data: [] }))
    await expect(createExpoPushClient({ fetch: short.fn }).send([msg(1)])).rejects.toThrow()
  })

  it('timeout aborta a requisição', async () => {
    const hang = (async (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })) as unknown as typeof fetch
    await expect(
      createExpoPushClient({ fetch: hang, timeoutMs: 20 }).send([msg(1)]),
    ).rejects.toThrow()
  })

  it('recibos: consulta em lotes de até 1000 ids e junta o resultado', async () => {
    const f = fakeFetch((_url, init) => {
      const { ids } = JSON.parse(String(init.body)) as { ids: string[] }
      return json({ data: Object.fromEntries(ids.map((id) => [id, { status: 'ok' }])) })
    })
    const ids = Array.from({ length: 1500 }, (_, i) => `r${i}`)
    const receipts = await createExpoPushClient({ fetch: f.fn }).getReceipts(ids)
    expect(f.calls.map((c) => c.url)).toEqual([EXPO_RECEIPTS_URL, EXPO_RECEIPTS_URL])
    expect(EXPO_RECEIPTS_URL).toBe('https://exp.host/--/api/v2/push/getReceipts')
    expect((f.calls[0].body as { ids: string[] }).ids).toHaveLength(1000)
    expect(Object.keys(receipts)).toHaveLength(1500)
  })
})
