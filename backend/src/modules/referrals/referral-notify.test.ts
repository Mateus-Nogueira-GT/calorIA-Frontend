import { describe, expect, it, vi } from 'vitest'
import { fakeFastify } from '../../shared/testing/fake-fastify.js'
import { listForUser } from '../notifications/notifications.service.js'
import type { ExpoMessage, PushClient } from '../push/push.client.js'
import { notifyReferrer } from './referral-notify.js'

const REFERRER = '11111111-1111-4111-8111-111111111111'
const REFERRED = '22222222-2222-4222-8222-222222222222'
const params = { referrerId: REFERRER, referredId: REFERRED, referredName: 'Maria Silva' }

function client(send: PushClient['send']): PushClient {
  return { send, getReceipts: async () => ({}) }
}

describe('notifyReferrer', () => {
  it('grava a notificação e envia um push por aparelho ativo', async () => {
    const fake = fakeFastify([
      [
        'FROM push_devices',
        [{ expo_token: 'ExponentPushToken[a]' }, { expo_token: 'ExponentPushToken[b]' }],
      ],
    ])
    const sent: ExpoMessage[][] = []
    await notifyReferrer(
      fake.fastify,
      params,
      client(async (m) => {
        sent.push(m)
        return m.map(() => ({ status: 'ok' as const, id: 'x' }))
      }),
    )
    const insert = fake.calls.find((c) => c.sql.includes('INSERT INTO notifications'))
    expect(insert?.params).toEqual([
      REFERRER,
      null,
      'referral_reward',
      'Maria entrou pelo seu cupom: +15 créditos',
      null,
    ])
    expect(JSON.stringify(insert?.params)).not.toContain(REFERRED)
    expect(JSON.stringify(insert?.params)).not.toContain('Silva')
    const select = fake.calls.find((c) => c.sql.includes('FROM push_devices'))
    expect(select?.sql).toContain('disabled_at IS NULL')
    expect(select?.params).toEqual([REFERRER])
    expect(sent).toHaveLength(1)
    expect(sent[0].map((m) => m.to)).toEqual(['ExponentPushToken[a]', 'ExponentPushToken[b]'])
    for (const m of sent[0]) {
      expect(m.data).toEqual({ type: 'referral_reward' })
      expect(m.body).toBe('Maria entrou pelo seu cupom: +15 créditos')
    }
  })

  it('sem aparelhos, não envia push', async () => {
    const fake = fakeFastify()
    const send = vi.fn()
    await notifyReferrer(fake.fastify, params, client(send))
    expect(send).not.toHaveBeenCalled()
  })

  it('não lança quando o push falha', async () => {
    const fake = fakeFastify([['FROM push_devices', [{ expo_token: 'ExponentPushToken[a]' }]]])
    await expect(
      notifyReferrer(
        fake.fastify,
        params,
        client(() => Promise.reject(new Error('expo fora'))),
      ),
    ).resolves.toBeUndefined()
    expect(fake.logs.some((l) => l.level === 'error')).toBe(true)
  })

  it('não lança quando o banco falha e ainda tenta o push', async () => {
    const fake = fakeFastify([
      ['INSERT INTO notifications', new Error('db')],
      ['FROM push_devices', [{ expo_token: 'ExponentPushToken[a]' }]],
    ])
    const send = vi.fn(async () => [{ status: 'ok' as const, id: 'x' }])
    await expect(notifyReferrer(fake.fastify, params, client(send))).resolves.toBeUndefined()
    expect(send).toHaveBeenCalledOnce()
  })

  it('a lista de notificações de quem indicou não traz nome nem id de quem entrou', async () => {
    const fake = fakeFastify([['FROM push_devices', []]])
    await notifyReferrer(fake.fastify, params, client(vi.fn()))
    const insert = fake.calls.find((c) => c.sql.includes('INSERT INTO notifications'))
    expect(insert?.params[1]).toBeNull()
    const list = fakeFastify([
      [
        'FROM notifications n',
        [
          {
            id: '44444444-4444-4444-8444-444444444444',
            type: 'referral_reward',
            message: String(insert?.params[3]),
            target_id: null,
            read_at: null,
            created_at: '2026-12-09',
            actor_id: null,
            actor_full_name: null,
            actor_username: null,
          },
        ],
      ],
      ['COUNT(*)', [{ count: 1 }]],
    ])
    const { items } = await listForUser(list.fastify, REFERRER)
    const json = JSON.stringify(items)
    expect(json).not.toContain(REFERRED)
    expect(json).not.toContain('Silva')
    expect(items[0].actor).toEqual({ id: 'system', name: 'CalorIA' })
    expect(items[0].message).toBe('Maria entrou pelo seu cupom: +15 créditos')
  })
})
