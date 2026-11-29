import { z } from 'zod'

// Contrato fechado em spec 2026-11-29 §7.1. O token é string livre aqui de
// propósito: token malformado responde 422 INVALID_PUSH_TOKEN (no handler),
// não o 400 genérico da validação.

export const pushPlatformEnum = z.enum(['ios', 'android'])

export const registerDeviceBodySchema = z.object({
  token: z.string().max(512),
  platform: pushPlatformEnum,
  // IANA do aparelho; inválido ou ausente vira America/Sao_Paulo.
  timezone: z.string().max(64).optional(),
  app_version: z.string().max(32).optional(),
})

export const deviceSeenBodySchema = z.object({
  token: z.string().max(512),
  timezone: z.string().max(64).optional(),
})

export const deviceTokenParamsSchema = z.object({
  token: z.string().max(512),
})

export const openedBodySchema = z.object({
  send_id: z.string().uuid(),
})

export const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
})

export type RegisterDeviceBody = z.infer<typeof registerDeviceBodySchema>
export type DeviceSeenBody = z.infer<typeof deviceSeenBodySchema>
