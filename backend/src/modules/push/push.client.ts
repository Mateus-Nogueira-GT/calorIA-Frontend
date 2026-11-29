/**
 * Cliente mínimo da Expo Push API (fetch). Injetável: os testes nunca chamam o
 * Expo de verdade. Um `send` é uma requisição de até 100 mensagens (limite da
 * API); quem chama faz os lotes e decide o que fazer com a falha de cada um.
 */

export const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send'
export const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
export const EXPO_SEND_BATCH = 100
const RECEIPTS_BATCH = 1000

export interface ExpoMessage {
  to: string
  title: string
  body: string
  data: Record<string, unknown>
  channelId?: string
  sound?: 'default'
  priority?: 'default' | 'normal' | 'high'
}

export type ExpoTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message?: string; details?: { error?: string } }

export type ExpoReceipt =
  | { status: 'ok' }
  | { status: 'error'; message?: string; details?: { error?: string } }

export interface PushClient {
  send(messages: ExpoMessage[]): Promise<ExpoTicket[]>
  getReceipts(ids: string[]): Promise<Record<string, ExpoReceipt>>
}

export function createExpoPushClient(
  opts: { accessToken?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): PushClient {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 10_000
  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/json',
  }
  if (opts.accessToken) headers.authorization = `Bearer ${opts.accessToken}`

  async function post(url: string, body: unknown): Promise<unknown> {
    const res = await doFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`Expo push HTTP ${res.status}`)
    return res.json()
  }

  return {
    async send(messages) {
      if (messages.length > EXPO_SEND_BATCH)
        throw new Error(`Lote de push acima de ${EXPO_SEND_BATCH} mensagens`)
      if (messages.length === 0) return []
      const { data } = (await post(EXPO_SEND_URL, messages)) as { data?: ExpoTicket[] }
      if (!Array.isArray(data) || data.length !== messages.length)
        throw new Error('Expo push: resposta sem um ticket por mensagem')
      return data
    },
    async getReceipts(ids) {
      const out: Record<string, ExpoReceipt> = {}
      for (let i = 0; i < ids.length; i += RECEIPTS_BATCH) {
        const { data } = (await post(EXPO_RECEIPTS_URL, {
          ids: ids.slice(i, i + RECEIPTS_BATCH),
        })) as { data?: Record<string, ExpoReceipt> }
        Object.assign(out, data ?? {})
      }
      return out
    },
  }
}
