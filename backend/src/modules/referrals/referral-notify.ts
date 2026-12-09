import type { FastifyInstance } from 'fastify'
import { env } from '../../shared/env.js'
import { createNotification } from '../notifications/notifications.service.js'
import { EXPO_SEND_BATCH, type PushClient, createExpoPushClient } from '../push/push.client.js'
import { referralRewardMessage } from './referral-policy.js'

/**
 * Avisa quem indicou que o cupom foi usado: notificação no app e push (best-effort).
 * Nunca lança: cada etapa falha isolada e só gera log.
 */
export async function notifyReferrer(
  f: FastifyInstance,
  p: { referrerId: string; referredId: string; referredName: string | null },
  client?: PushClient,
): Promise<void> {
  const message = referralRewardMessage(p.referredName)
  try {
    await createNotification(f, {
      userId: p.referrerId,
      // Sem ator: a lista de notificações não pode expor nome completo nem id de quem entrou.
      actorId: null,
      type: 'referral_reward',
      message,
    })
  } catch (err) {
    f.log.error({ err }, 'Referral notification insert failed')
  }
  try {
    const devices = await f.db<
      { expo_token: string }[]
    >`SELECT expo_token FROM push_devices WHERE user_id=${p.referrerId} AND disabled_at IS NULL`
    if (devices.length === 0) return
    const push = client ?? createExpoPushClient({ accessToken: env.EXPO_ACCESS_TOKEN })
    const messages = devices.map((d) => ({
      to: d.expo_token,
      title: 'CalorIA',
      body: message,
      data: { type: 'referral_reward' },
      sound: 'default' as const,
      priority: 'high' as const,
    }))
    for (let i = 0; i < messages.length; i += EXPO_SEND_BATCH) {
      try {
        await push.send(messages.slice(i, i + EXPO_SEND_BATCH))
      } catch (err) {
        f.log.error({ err }, 'Referral push send failed')
      }
    }
  } catch (err) {
    f.log.error({ err }, 'Referral push lookup failed')
  }
}
