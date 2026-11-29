import type { FastifyInstance } from 'fastify'
import { AppError } from '../../shared/errors.js'
import type { DeviceSeenBody, RegisterDeviceBody } from './push.schemas.js'

/** Fuso usado quando o aparelho não manda um IANA válido (spec §3.5). */
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo'

const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[^\]]+\]$/

export function isValidExpoToken(token: string): boolean {
  return token.length <= 200 && EXPO_TOKEN_RE.test(token)
}

/** IANA válido para o Intl; senão America/Sao_Paulo. */
export function normalizeTimezone(tz: string | undefined | null): string {
  if (!tz || tz.length > 64) return DEFAULT_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return DEFAULT_TIMEZONE
  }
}

function assertToken(token: string) {
  if (!isValidExpoToken(token))
    throw new AppError(422, 'INVALID_PUSH_TOKEN', 'Token de notificação inválido.')
}

/**
 * Upsert pelo token. Reatribui o aparelho se ele estava em outra conta (R8) e
 * religa um aparelho desligado pelo recibo (o app só registra com permissão).
 */
export async function registerDevice(
  fastify: FastifyInstance,
  userId: string,
  body: RegisterDeviceBody,
): Promise<void> {
  assertToken(body.token)
  const timezone = normalizeTimezone(body.timezone)
  const appVersion = body.app_version ?? null
  await fastify.db`
    INSERT INTO push_devices (user_id, expo_token, platform, timezone, app_version)
    VALUES (${userId}, ${body.token}, ${body.platform}, ${timezone}, ${appVersion})
    ON CONFLICT (expo_token) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      platform = EXCLUDED.platform,
      timezone = EXCLUDED.timezone,
      app_version = COALESCE(EXCLUDED.app_version, push_devices.app_version),
      last_seen_at = NOW(),
      disabled_at = NULL
  `
}

/** App voltou ao primeiro plano: R5 (last_seen_at) e fuso atual. Só o próprio aparelho. */
export async function markDeviceSeen(
  fastify: FastifyInstance,
  userId: string,
  body: DeviceSeenBody,
): Promise<void> {
  assertToken(body.token)
  const timezone = body.timezone === undefined ? null : normalizeTimezone(body.timezone)
  await fastify.db`
    UPDATE push_devices
    SET last_seen_at = NOW(), timezone = COALESCE(${timezone}::text, timezone)
    WHERE expo_token = ${body.token} AND user_id = ${userId}
  `
}

/** Logout: remove o token do aparelho. Idempotente; só o do próprio usuário. */
export async function removeDevice(
  fastify: FastifyInstance,
  userId: string,
  token: string,
): Promise<void> {
  assertToken(token)
  await fastify.db`DELETE FROM push_devices WHERE expo_token = ${token} AND user_id = ${userId}`
}

/** Toque na notificação. Guarda a primeira abertura; send_id de outra conta → 404. */
export async function markOpened(
  fastify: FastifyInstance,
  userId: string,
  sendId: string,
): Promise<void> {
  const rows = await fastify.db`
    UPDATE push_sends SET opened_at = COALESCE(opened_at, NOW())
    WHERE id = ${sendId} AND user_id = ${userId}
    RETURNING id
  `
  if (rows.length === 0) throw new AppError(404, 'PUSH_SEND_NOT_FOUND', 'Envio não encontrado.')
}
