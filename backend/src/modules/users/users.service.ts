import type { FastifyInstance } from 'fastify'
import { env } from '../../shared/env.js'
import { AppError } from '../../shared/errors.js'
import { asaasFromEnv } from '../subscriptions/subscriptions.config.js'
import { cancelOnAccountDeletion } from '../subscriptions/subscriptions.service.js'
import type { Profile, UpdateProfileBody } from './users.schemas.js'

/**
 * Retorna o perfil completo do usuário autenticado.
 */
/**
 * `weight_kg` é DECIMAL(5,2) e o postgres.js devolve DECIMAL como STRING — para
 * não perder precisão. O profileSchema declara z.number(), e o Fastify valida a
 * RESPOSTA: com a string, a serialização falhava e a rota devolvia 500.
 *
 * O efeito era pior do que parece. O UPDATE gravava normalmente e só a resposta
 * quebrava, então bastava o usuário informar o peso uma vez no onboarding para
 * TODO `GET /users/me` daquela conta passar a dar 500 — para sempre. Foi o que
 * a Apple viu ao revisar ("Ocorreu um erro inesperado" é a mensagem do handler
 * 500 do backend, não do app).
 *
 * Os outros módulos que leem decimais (weight, food-log, diets) já convertiam
 * com Number(); users era o único que devolvia a linha crua.
 */
interface DbProfileRow extends Omit<Profile, 'weight_kg' | 'target_weight_kg'> {
  weight_kg: string | number | null
  target_weight_kg: string | number | null
}

const toNumberOrNull = (v: string | number | null | undefined) =>
  v === null || v === undefined ? null : Number(v)

export function toProfile(row: DbProfileRow): Profile {
  return {
    ...row,
    weight_kg: toNumberOrNull(row.weight_kg),
    target_weight_kg: toNumberOrNull(row.target_weight_kg),
  }
}

export async function getUserProfile(fastify: FastifyInstance, userId: string): Promise<Profile> {
  const [profile] = await fastify.db<DbProfileRow[]>`
    SELECT
      p.id,
      p.is_admin,
      p.username,
      p.full_name,
      p.avatar_url,
      p.avatar_emoji,
      p.weight_kg,
      p.height_cm,
      p.birth_date::TEXT AS birth_date,
      p.gender,
      p.goal,
      p.activity_level,
      p.body_type,
      p.coach_personality,
      p.coach_gender,
      p.dietary_restrictions,
      p.allergies,
      -- S1: sequência parada (último dia antes de ontem em Brasília) vale 0.
      CASE WHEN s.last_active_date < (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1
        THEN 0 ELSE s.current_streak END AS current_streak,
      -- Push (035). Via to_jsonb para o perfil seguir funcionando num banco
      -- ainda sem a 035 (mesmo padrão de total_fiber nas dietas).
      (to_jsonb(p) ->> 'target_weight_kg')::numeric AS target_weight_kg,
      COALESCE((to_jsonb(p) ->> 'push_reminders_enabled')::boolean, TRUE) AS push_reminders_enabled,
      COALESCE((to_jsonb(p) ->> 'push_show_numbers')::boolean, FALSE) AS push_show_numbers,
      p.created_at::TEXT AS created_at,
      p.updated_at::TEXT AS updated_at
    FROM profiles p
    LEFT JOIN streaks s ON s.user_id = p.id
    WHERE p.id = ${userId}
  `

  if (!profile) {
    throw new AppError(404, 'PROFILE_NOT_FOUND', 'Perfil não encontrado')
  }

  return toProfile(profile)
}

/**
 * Atualiza campos do perfil do usuário autenticado.
 * Apenas os campos enviados são alterados (partial update).
 */
export async function updateUserProfile(
  fastify: FastifyInstance,
  userId: string,
  data: UpdateProfileBody,
): Promise<Profile> {
  try {
    // postgres.js suporta sql(objeto) para gerar "col1 = $1, col2 = $2" dinamicamente
    const result = await fastify.db`
      UPDATE profiles
      SET
        ${fastify.db(data, ...(Object.keys(data) as (keyof UpdateProfileBody)[]))},
        updated_at = NOW()
      WHERE id = ${userId}
    `
    if (result.count === 0) {
      throw new AppError(404, 'PROFILE_NOT_FOUND', 'Perfil não encontrado')
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      throw new AppError(409, 'USERNAME_TAKEN', 'Este username já está em uso')
    }
    throw err
  }

  // Retorna o perfil completo (mesma projeção de getUserProfile, com todos os campos).
  return getUserProfile(fastify, userId)
}

/**
 * Detecta o formato pela assinatura dos bytes. Cobre o que o app envia: o
 * react-native-image-picker devolve JPEG ou PNG quando redimensiona, mas passa
 * GIF, WebP e HEIC/HEIF originais (iOS não reprocessa GIF; Android devolve o
 * arquivo original quando não precisa redimensionar), e no web vai o arquivo
 * do usuário. Qualquer outra coisa (JSON, SVG, HTML) → null.
 */
export function detectImageType(buf: Buffer): { contentType: string; ext: string } | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { contentType: 'image/png', ext: 'png' }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { contentType: 'image/jpeg', ext: 'jpg' }
  }
  const ascii = (start: number, end: number) => buf.subarray(start, end).toString('latin1')
  if (buf.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) {
    return { contentType: 'image/gif', ext: 'gif' }
  }
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return { contentType: 'image/webp', ext: 'webp' }
  }
  if (buf.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (HEIC_BRANDS.has(brand)) return { contentType: 'image/heic', ext: 'heic' }
    if (HEIF_BRANDS.has(brand)) return { contentType: 'image/heif', ext: 'heif' }
    if (AVIF_BRANDS.has(brand)) return { contentType: 'image/avif', ext: 'avif' }
  }
  return null
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'])
const HEIF_BRANDS = new Set(['mif1', 'msf1', 'heif'])
const AVIF_BRANDS = new Set(['avif', 'avis'])

/**
 * Sobe a foto de perfil (data URL base64) para o Storage e grava a URL pública.
 */
export async function uploadUserAvatar(
  fastify: FastifyInstance,
  userId: string,
  dataUrl: string,
): Promise<Profile> {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl)
  if (!match) {
    throw new AppError(422, 'INVALID_IMAGE', 'Imagem inválida. Envie um data URL base64.')
  }

  const buffer = Buffer.from(match[2], 'base64')
  // A1 do pente fino: o tipo gravado vem dos bytes, não do declarado. Antes um
  // JSON de JWKS subia como image/png e virava um arquivo público no Storage.
  const detected = detectImageType(buffer)
  if (!detected) {
    throw new AppError(422, 'INVALID_IMAGE', 'Imagem inválida. Envie uma foto PNG, JPEG ou WebP.')
  }
  const { contentType, ext } = detected
  const path = `${userId}/${Date.now()}.${ext}`

  const { error } = await fastify.supabase.storage
    .from('avatars')
    .upload(path, buffer, { contentType, upsert: true })

  if (error) {
    fastify.log.error(error, 'Falha ao enviar avatar para o Storage')
    throw new AppError(502, 'UPLOAD_FAILED', 'Não foi possível enviar a imagem. Tente novamente.')
  }

  const {
    data: { publicUrl },
  } = fastify.supabase.storage.from('avatars').getPublicUrl(path)

  const result = await fastify.db`
    UPDATE profiles SET avatar_url = ${publicUrl}, updated_at = NOW() WHERE id = ${userId}
  `
  if (result.count === 0) {
    throw new AppError(404, 'PROFILE_NOT_FOUND', 'Perfil não encontrado')
  }

  // H3 da spec: remove as fotos antigas do prefixo do usuário (cada upload
  // criava um arquivo novo e os anteriores acumulavam para sempre).
  // Best-effort: falha aqui nunca derruba a troca de avatar.
  //
  // R2: estas duas idas ao Storage ficam DENTRO do request de propósito. A API
  // roda como função serverless na Vercel (vercel.json -> api/handler.js), e
  // ali o processo congela assim que a resposta sai: um fire-and-forget depois
  // do reply.send simplesmente não executaria, e o vazamento de storage que o
  // H3 fechou voltaria em silêncio. O gargalo que o usuário sentia era o
  // timeout de 10s do CLIENTE (corrigido para 75s em profile.service.ts), não
  // este trecho — a função tem maxDuration de 300s. Tirar daqui exige fila ou
  // cron, não um `void`.
  try {
    const { data: files } = await fastify.supabase.storage.from('avatars').list(userId)
    const stale = (files ?? [])
      .filter((f) => `${userId}/${f.name}` !== path)
      .map((f) => `${userId}/${f.name}`)
    if (stale.length > 0) {
      await fastify.supabase.storage.from('avatars').remove(stale)
    }
  } catch (err) {
    fastify.log.warn(err, 'Falha ao limpar avatares antigos do Storage')
  }

  return getUserProfile(fastify, userId)
}

/**
 * Exclui permanentemente a conta do usuário autenticado.
 *
 * A ordem importa: as fotos do Storage saem ANTES do usuário, porque os
 * arquivos não são alcançados por foreign key — se o auth.users sumisse
 * primeiro e o Storage falhasse, as imagens ficariam órfãs para sempre, sem
 * dono a partir do qual encontrá-las.
 *
 * Os dados do banco não são apagados aqui um a um: as 12 tabelas referenciam
 * auth.users(id) com ON DELETE CASCADE, então remover o usuário do Auth leva
 * junto perfil, refeições, dietas, feed, amizades, streaks e histórico. Fazer
 * DELETEs manuais além disso só criaria uma segunda lista para manter em dia a
 * cada tabela nova.
 */
/**
 * AP1: a conta demo entregue à App Review não pode ser destruída pelo próprio
 * revisor. A guideline 5.1.1(v) obriga o app a oferecer exclusão de conta, e o
 * revisor testa esse fluxo — sem esta trava, a credencial que está no App Store
 * Connect morre e a submissão seguinte volta com "demo account does not work".
 *
 * Vale para QUALQUER conta marcada is_demo, não só a da Apple.
 */
export function assertNotDemoAccount(profile: { is_demo?: boolean } | undefined): void {
  if (profile?.is_demo) {
    throw new AppError(
      403,
      'DEMO_ACCOUNT_PROTECTED',
      'Esta é uma conta de demonstração e não pode ser excluída.',
    )
  }
}

export async function deleteUserAccount(fastify: FastifyInstance, userId: string): Promise<void> {
  const [profile] = await fastify.db<{ is_demo: boolean }[]>`
    SELECT is_demo FROM profiles WHERE id = ${userId}
  `
  assertNotDemoAccount(profile)

  // Para as cobranças futuras no Asaas. Best-effort: nunca impede a exclusão.
  if (env.SUBSCRIPTIONS_ENABLED && env.ASAAS_API_KEY)
    await cancelOnAccountDeletion(fastify, asaasFromEnv(fastify), userId)

  // Best-effort: uma falha aqui não pode impedir o usuário de excluir a conta —
  // o direito à exclusão vale mais do que alguns arquivos órfãos no bucket.
  try {
    const { data: files } = await fastify.supabase.storage.from('avatars').list(userId)
    const paths = (files ?? []).map((f) => `${userId}/${f.name}`)
    if (paths.length > 0) {
      await fastify.supabase.storage.from('avatars').remove(paths)
    }
  } catch (err) {
    fastify.log.warn({ err, userId }, 'Falha ao remover avatares na exclusão de conta')
  }

  const { error } = await fastify.supabase.auth.admin.deleteUser(userId)

  // A3 do pente fino: o retry do app chega depois de o 1º DELETE já ter
  // apagado o usuário. "Não existe" é o estado pedido, então é sucesso.
  const { status, code } = (error ?? {}) as { status?: number; code?: string }
  if (error && (status === 404 || code === 'user_not_found')) {
    fastify.log.info({ userId }, 'Conta já excluída (exclusão repetida)')
    return
  }

  if (error) {
    fastify.log.error({ err: error, userId }, 'Falha ao excluir conta')
    throw new AppError(502, 'DELETE_FAILED', 'Não foi possível excluir a conta. Tente novamente.')
  }

  fastify.log.info({ userId }, 'Conta excluída a pedido do usuário')
}
