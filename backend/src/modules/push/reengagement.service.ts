import type postgres from 'postgres'
import { EXPO_SEND_BATCH, type ExpoMessage, type PushClient } from './push.client.js'
import {
  type PlanMeal,
  REENGAGEMENT_RULES,
  type ReengagementDecision,
  type ReengagementRules,
  type ReengagementSend,
  type ReengagementState,
  type SkipReason,
  allowed,
  nextReengagementStep,
} from './reengagement.engine.js'
import { stableHash } from './reengagement.messages.js'
import { localParts } from './zoned-time.js'

/**
 * Tick do reengajamento (spec 2026-11-29 §8.2), a cada 15 min:
 *  1. monta o estado em lote (um SELECT);
 *  2. roda o motor puro e grava as entradas (R2) e os skips;
 *  3. disjuntor (R7): acima de `maxSends`, nada sai e tudo vira circuit_breaker;
 *  4. reserva os envios em push_sends (o UNIQUE evita duplicar entre ticks
 *     concorrentes: só envia quem conseguiu inserir);
 *  5. jitter: cada envio tem um atraso determinístico dentro de até 4 min,
 *     esperado dentro do próprio tick (Expo não agenda envio);
 *  6. revalida logo antes de enviar (R4) e envia pelo Expo em lotes de 100.
 *
 * A reserva é gravada como `failed` com reason `in_flight` e vira `sent` (ou
 * `failed` com o erro) depois do ticket: se a função cair no meio, o passo
 * nunca é reenviado (R1). Em dry-run a reserva já é `dry_run` e o Expo não é
 * chamado (nem há espera de jitter).
 */

export interface TickConfig {
  enabled: boolean
  dryRun: boolean
  /** null = todos; lista = só esses ids (id malformado não casa com ninguém). */
  allowlist: string[] | null
  maxSends: number
  /** Quanto o tick olha para trás no máximo (R1 depois de queda). Padrão 30. */
  maxLookbackMinutes?: number
}

export interface TickLogger {
  info(obj: unknown, msg?: string): void
  warn(obj: unknown, msg?: string): void
  error(obj: unknown, msg?: string): void
}

export interface TickDeps {
  db: postgres.Sql
  log: TickLogger
  client: PushClient
  config: TickConfig
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  rules?: ReengagementRules
  /** Mensagens por requisição ao Expo (máx. 100). */
  batchSize?: number
}

export interface TickResult {
  status: 'disabled' | 'ok' | 'circuit_breaker'
  evaluated: number
  enrolled: number
  skipped: number
  planned: number
  sent: number
  dryRun: number
  failed: number
  cancelled: number
}

const JITTER_BUCKET_MS = 15_000
const DEFAULT_LOOKBACK_MINUTES = 30

/**
 * Reivindica a janela deste tick: [max(fim anterior, agora − lookback), agora).
 * A trava da linha (FOR UPDATE) serializa ticks concorrentes: o segundo lê o
 * fim já avançado pelo primeiro e fica com o resto (ou com janela vazia).
 * Primeira execução: [agora − 15 min, agora).
 */
async function claimWindow(
  db: postgres.Sql,
  now: Date,
  lookbackMinutes: number,
  firstWindowMinutes: number,
): Promise<{ start: Date; end: Date }> {
  const firstStart = new Date(now.getTime() - firstWindowMinutes * 60_000)
  await db`INSERT INTO push_tick_state (id, last_window_end) VALUES (1, ${firstStart})
    ON CONFLICT (id) DO NOTHING`
  const [row] = await db<{ previous: Date }[]>`
    WITH prev AS (
      SELECT last_window_end AS previous FROM push_tick_state WHERE id = 1 FOR UPDATE
    )
    UPDATE push_tick_state t
    SET last_window_end = GREATEST(t.last_window_end, ${now}::timestamptz)
    FROM prev WHERE t.id = 1
    RETURNING prev.previous
  `
  const floor = now.getTime() - lookbackMinutes * 60_000
  return { start: new Date(Math.max(new Date(row.previous).getTime(), floor)), end: now }
}
const IN_FLIGHT = 'in_flight'

interface StateRow {
  user_id: string
  tz: string
  last: string
  reg_days: number
  current_streak: number | null
  last_active_date: string | null
  target_weight_kg: string | null
  goal: string | null
  push_show_numbers: boolean
  latest_kg: string | null
  last_seen: Date | null
  enrolled_day: number | null
  steps: number[]
  recent: Date[]
  plan: PlanMeal[] | null
}

const num = (v: string | number | null) => (v === null ? null : Number(v))

async function loadStates(db: postgres.Sql, now: Date, allowlist: string[] | null) {
  const all = allowlist === null
  const rows = await db<StateRow[]>`
    WITH valid_tz AS (
      SELECT name FROM pg_timezone_names
      WHERE name IN (SELECT DISTINCT timezone FROM push_devices WHERE disabled_at IS NULL)
    ),
    cand AS (
      -- Fuso do aparelho visto por último; inválido → São Paulo.
      SELECT DISTINCT ON (d.user_id) d.user_id,
             CASE WHEN v.name IS NULL THEN 'America/Sao_Paulo' ELSE d.timezone END AS tz
      FROM push_devices d
      JOIN profiles p ON p.id = d.user_id AND p.push_reminders_enabled
      LEFT JOIN valid_tz v ON v.name = d.timezone
      WHERE d.disabled_at IS NULL
        AND (${all}::boolean OR d.user_id::text IN (
          SELECT jsonb_array_elements_text(${db.json(allowlist ?? [])}::jsonb)))
      ORDER BY d.user_id, d.last_seen_at DESC
    ),
    base AS (
      SELECT c.user_id, c.tz, user_last_registro(c.user_id, c.tz) AS last FROM cand c
    )
    SELECT b.user_id, b.tz, b.last::text AS last,
      user_registro_days(b.user_id, b.tz, b.last) AS reg_days,
      s.current_streak, s.last_active_date::text AS last_active_date,
      p.target_weight_kg, p.goal, p.push_show_numbers,
      (SELECT w.weight_kg FROM weight_entries w WHERE w.user_id = b.user_id
        ORDER BY w.date DESC, w.created_at DESC LIMIT 1) AS latest_kg,
      (SELECT max(d.last_seen_at) FROM push_devices d WHERE d.user_id = b.user_id) AS last_seen,
      e.enrolled_day,
      COALESCE((SELECT array_agg(ps.step) FROM push_sends ps
        WHERE ps.user_id = b.user_id AND ps.kind = 'reengagement' AND ps.episode_date = b.last),
        '{}') AS steps,
      COALESCE((SELECT array_agg(ps.sent_at) FROM push_sends ps
        WHERE ps.user_id = b.user_id AND ps.sent_at > ${now}::timestamptz - interval '48 hours'
          AND (ps.status IN ('sent', 'dry_run') OR (ps.status = 'failed' AND ps.reason = ${IN_FLIGHT}))),
        '{}') AS recent,
      (SELECT jsonb_agg(jsonb_build_object('mealType', dm.meal_type, 'name', dm.name,
                'time', dm.time_suggestion, 'kcal', COALESCE(dm.total_calories, 0))
              ORDER BY dm.sort_order)
         FROM diet_meals dm JOIN diet_days dd ON dd.id = dm.diet_day_id
        WHERE dd.diet_id = (SELECT dt.id FROM diets dt WHERE dt.user_id = b.user_id
                             AND dt.status = 'active' ORDER BY dt.created_at DESC LIMIT 1)
          AND dd.day_number = EXTRACT(ISODOW FROM (${now}::timestamptz AT TIME ZONE b.tz))::int
      ) AS plan
    FROM base b
    JOIN profiles p ON p.id = b.user_id
    LEFT JOIN streaks s ON s.user_id = b.user_id
    LEFT JOIN push_enrollments e ON e.user_id = b.user_id AND e.episode_date = b.last
    WHERE b.last IS NOT NULL
  `
  return rows.map(
    (r): ReengagementState => ({
      userId: r.user_id,
      timezone: r.tz,
      lastRegistro: r.last,
      registroDaysInWindow: r.reg_days,
      streak:
        r.current_streak === null
          ? null
          : { current: r.current_streak, lastActiveDate: r.last_active_date },
      planToday: r.plan,
      weight: { latestKg: num(r.latest_kg), targetKg: num(r.target_weight_kg), goal: r.goal },
      showNumbers: r.push_show_numbers,
      remindersEnabled: true,
      lastSeenAt: r.last_seen,
      recentPushes: r.recent.map((d) => new Date(d)),
      enrollment: r.enrolled_day === null ? null : { enrolledDay: r.enrolled_day },
      episodeSteps: r.steps,
    }),
  )
}

interface SendRow {
  user_id: string
  episode_date: string
  step: number
  planned_for: string | null
  status: 'sent' | 'dry_run' | 'skipped' | 'failed'
  reason: string | null
  sent_at: string | null
}

/** Insere linhas de push_sends do reengajamento; devolve só as que entraram. */
async function insertSends(db: postgres.Sql, rows: SendRow[]) {
  if (rows.length === 0) return []
  return db<{ id: string; user_id: string; step: number }[]>`
    INSERT INTO push_sends (user_id, kind, episode_date, step, planned_for, status, reason, sent_at)
    SELECT r.user_id, 'reengagement', r.episode_date, r.step, r.planned_for, r.status, r.reason, r.sent_at
    FROM jsonb_to_recordset(${db.json(rows as unknown as postgres.JSONValue)}::jsonb) AS r(
      user_id uuid, episode_date date, step int, planned_for timestamptz,
      status text, reason text, sent_at timestamptz)
    ON CONFLICT (user_id, episode_date, step) DO NOTHING
    RETURNING id, user_id, step
  `
}

interface Claimed {
  id: string
  state: ReengagementState & { lastRegistro: string }
  send: ReengagementSend
  offsetMs: number
}

async function finish(
  db: postgres.Sql,
  id: string,
  status: 'sent' | 'skipped' | 'failed',
  reason: string | null,
  at: Date,
  tickets: { id: string; token: string }[] = [],
) {
  await db`
    UPDATE push_sends
    SET status = ${status}, reason = ${reason},
        sent_at = ${status === 'sent' ? at : null},
        ticket_ids = ${db.json(tickets)}::jsonb
    WHERE id = ${id}
  `
}

interface Revalidation {
  user_id: string
  last: string | null
  reminders: boolean
  last_seen: Date | null
  tokens: string[]
}

/** R4: relê último registro, preferência, uso do app e tokens logo antes de enviar. */
async function revalidate(db: postgres.Sql, group: Claimed[]) {
  const input = group.map((c) => ({ user_id: c.state.userId, tz: c.state.timezone }))
  const rows = await db<Revalidation[]>`
    SELECT u.user_id, user_last_registro(u.user_id, u.tz)::text AS last,
      COALESCE(p.push_reminders_enabled, FALSE) AS reminders,
      (SELECT max(d.last_seen_at) FROM push_devices d WHERE d.user_id = u.user_id) AS last_seen,
      COALESCE((SELECT array_agg(d.expo_token ORDER BY d.created_at) FROM push_devices d
        WHERE d.user_id = u.user_id AND d.disabled_at IS NULL), '{}') AS tokens
    FROM jsonb_to_recordset(${db.json(input)}::jsonb) AS u(user_id uuid, tz text)
    LEFT JOIN profiles p ON p.id = u.user_id
  `
  return new Map(rows.map((r) => [r.user_id, r]))
}

export async function runReengagementTick(deps: TickDeps): Promise<TickResult> {
  const { db, log, config } = deps
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const rules = deps.rules ?? REENGAGEMENT_RULES
  const batchSize = Math.min(deps.batchSize ?? EXPO_SEND_BATCH, EXPO_SEND_BATCH)
  const result: TickResult = {
    status: 'ok',
    evaluated: 0,
    enrolled: 0,
    skipped: 0,
    planned: 0,
    sent: 0,
    dryRun: 0,
    failed: 0,
    cancelled: 0,
  }
  if (!config.enabled) return { ...result, status: 'disabled' }

  const tickAt = now()
  const window = await claimWindow(
    db,
    tickAt,
    config.maxLookbackMinutes ?? DEFAULT_LOOKBACK_MINUTES,
    rules.windowMinutes,
  )
  // Janela vazia: outro tick concorrente já cobriu até aqui.
  if (window.start.getTime() >= window.end.getTime()) return result

  const states = await loadStates(db, tickAt, config.allowlist)
  result.evaluated = states.length

  const decisions: {
    state: ReengagementState & { lastRegistro: string }
    d: ReengagementDecision
  }[] = []
  for (const state of states)
    decisions.push({
      state: state as ReengagementState & { lastRegistro: string },
      d: nextReengagementStep(state, tickAt, rules, window),
    })

  // R2: pontos de entrada.
  const enrollments = decisions.flatMap(({ state, d }) =>
    d.enroll
      ? [
          {
            user_id: state.userId,
            episode_date: d.enroll.episodeDate,
            enrolled_day: d.enroll.enrolledDay,
          },
        ]
      : [],
  )
  if (enrollments.length > 0) {
    const inserted = await db`
      INSERT INTO push_enrollments (user_id, episode_date, enrolled_day, enrolled_at)
      SELECT e.user_id, e.episode_date, e.enrolled_day, ${tickAt}::timestamptz
      FROM jsonb_to_recordset(${db.json(enrollments)}::jsonb) AS e(user_id uuid, episode_date date, enrolled_day int)
      ON CONFLICT (user_id, episode_date) DO NOTHING
      RETURNING user_id
    `
    result.enrolled = inserted.length
  }

  const skipRows: SendRow[] = decisions.flatMap(({ state, d }) =>
    d.skips.map((s) => ({
      user_id: state.userId,
      episode_date: state.lastRegistro,
      step: s.step,
      planned_for: s.plannedFor?.toISOString() ?? null,
      status: 'skipped' as const,
      reason: s.reason,
      sent_at: null,
    })),
  )
  result.skipped += (await insertSends(db, skipRows)).length

  const planned = decisions.filter((x) => x.d.send !== null)
  result.planned = planned.length
  if (planned.length === 0) return result

  const plannedRow = (
    { state, d }: (typeof planned)[number],
    status: SendRow['status'],
    reason: string | null,
    sentAt: Date | null,
  ): SendRow => ({
    user_id: state.userId,
    episode_date: state.lastRegistro,
    step: d.send?.step as number,
    planned_for: d.send?.plannedFor.toISOString() ?? null,
    status,
    reason,
    sent_at: sentAt?.toISOString() ?? null,
  })

  // R7: disjuntor global, antes de qualquer envio.
  if (planned.length > config.maxSends) {
    await insertSends(
      db,
      planned.map((p) => plannedRow(p, 'skipped', 'circuit_breaker', null)),
    )
    log.error(
      { total: planned.length, max: config.maxSends },
      `push reengajamento: disjuntor acionado (${planned.length} envios > ${config.maxSends})`,
    )
    return { ...result, status: 'circuit_breaker' }
  }

  if (config.dryRun) {
    const rows = await insertSends(
      db,
      planned.map((p) => plannedRow(p, 'dry_run', null, tickAt)),
    )
    result.dryRun = rows.length
    log.info({ ...result }, 'push reengajamento: tick (dry-run)')
    return result
  }

  // Reserva: só envia quem conseguiu inserir (ticks concorrentes não duplicam).
  const claimedRows = await insertSends(
    db,
    planned.map((p) => plannedRow(p, 'failed', IN_FLIGHT, tickAt)),
  )
  const byKey = new Map(planned.map((p) => [`${p.state.userId}|${p.d.send?.step}`, p]))
  const claimed: Claimed[] = claimedRows.flatMap((row) => {
    const p = byKey.get(`${row.user_id}|${row.step}`)
    if (!p?.d.send) return []
    const seed = `${p.state.userId}|${p.state.lastRegistro}|${p.d.send.step}`
    const offset = stableHash(`jitter|${seed}`) % rules.jitterMaxMs
    return [
      {
        id: row.id,
        state: p.state,
        send: p.d.send,
        offsetMs: Math.floor(offset / JITTER_BUCKET_MS) * JITTER_BUCKET_MS,
      },
    ]
  })

  // Jitter: grupos pelo atraso, em ordem; cada grupo espera, revalida e envia.
  const groups = new Map<number, Claimed[]>()
  for (const c of claimed) groups.set(c.offsetMs, [...(groups.get(c.offsetMs) ?? []), c])
  const start = tickAt.getTime()
  for (const offset of [...groups.keys()].sort((a, b) => a - b)) {
    const group = groups.get(offset) as Claimed[]
    const wait = start + offset - now().getTime()
    // Sempre passa pelo sleep (0 ms no primeiro grupo): ponto único antes da revalidação.
    await sleep(Math.max(0, wait))
    await sendGroup(deps, group, rules, result, batchSize, now)
  }

  log.info({ ...result }, 'push reengajamento: tick')
  return result
}

async function sendGroup(
  deps: TickDeps,
  group: Claimed[],
  rules: ReengagementRules,
  result: TickResult,
  batchSize: number,
  now: () => Date,
) {
  const { db, client, log } = deps
  const fresh = await revalidate(db, group)
  const ready: { c: Claimed; tokens: string[] }[] = []
  for (const c of group) {
    const r = fresh.get(c.state.userId)
    let reason: SkipReason | null = null
    if (!r || !r.reminders || r.last !== c.state.lastRegistro) reason = 'became_active'
    // O jitter pode empurrar um alvo de 20h5x para depois das 21h.
    else if (!allowed(localParts(now(), c.state.timezone).minutes, rules)) reason = 'quiet_hours'
    else if (
      r.last_seen &&
      now().getTime() - new Date(r.last_seen).getTime() < rules.recentlyOpenHours * 3_600_000
    )
      reason = 'recently_open'
    else if (r.tokens.length === 0) reason = 'no_device'
    if (reason) {
      await finish(db, c.id, 'skipped', reason, now())
      result.cancelled++
      continue
    }
    ready.push({ c, tokens: (r as Revalidation).tokens })
  }

  const messages: { sendId: string; msg: ExpoMessage }[] = ready.flatMap(({ c, tokens }) =>
    tokens.map((to) => ({
      sendId: c.id,
      msg: {
        to,
        title: c.send.title,
        body: c.send.body,
        data: {
          kind: 'reengagement',
          send_id: c.id,
          step: c.send.step,
          deep_link: c.send.deepLink,
        },
        channelId: 'lembretes',
        sound: 'default' as const,
        priority: 'high' as const,
      },
    })),
  )

  const outcome = new Map<string, { ok: { id: string; token: string }[]; errors: string[] }>()
  for (const { c } of ready) outcome.set(c.id, { ok: [], errors: [] })
  const unregistered: string[] = []
  for (let i = 0; i < messages.length; i += batchSize) {
    const chunk = messages.slice(i, i + batchSize)
    try {
      const tickets = await client.send(chunk.map((m) => m.msg))
      tickets.forEach((t, j) => {
        const { sendId, msg } = chunk[j]
        const o = outcome.get(sendId)
        if (!o) return
        if (t.status === 'ok') o.ok.push({ id: t.id, token: msg.to })
        else {
          const code = t.details?.error ?? 'expo_ticket_error'
          o.errors.push(code)
          if (code === 'DeviceNotRegistered') unregistered.push(msg.to)
        }
      })
    } catch (err) {
      log.warn({ err, size: chunk.length }, 'push reengajamento: lote do Expo falhou')
      for (const { sendId } of chunk) outcome.get(sendId)?.errors.push('expo_error')
    }
  }

  if (unregistered.length > 0)
    await db`UPDATE push_devices SET disabled_at = ${now()}
      WHERE expo_token = ANY(${unregistered}) AND disabled_at IS NULL`

  for (const [id, o] of outcome) {
    if (o.ok.length > 0) {
      await finish(db, id, 'sent', null, now(), o.ok)
      result.sent++
    } else {
      await finish(db, id, 'failed', o.errors[0] ?? 'expo_error', now())
      result.failed++
    }
  }
}

export interface ReceiptsDeps {
  db: postgres.Sql
  log: TickLogger
  client: PushClient
  now?: () => Date
}

/**
 * Recibos do Expo (a cada hora): `DeviceNotRegistered` preenche disabled_at no
 * aparelho do ticket; os outros erros são ignorados. O Expo guarda recibos por
 * 24 h e eles aparecem ~15 min depois do envio. Envio com todos os recibos
 * lidos ganha receipts_checked_at e não é consultado de novo.
 */
export async function processPushReceipts(
  deps: ReceiptsDeps,
): Promise<{ checked: number; disabled: number }> {
  const { db, log, client } = deps
  const now = (deps.now ?? (() => new Date()))()
  const rows = await db<{ id: string; ticket_ids: { id: string; token: string }[] }[]>`
    SELECT id, ticket_ids FROM push_sends
    WHERE status = 'sent' AND receipts_checked_at IS NULL
      AND sent_at <= ${now}::timestamptz - interval '15 minutes'
      AND sent_at > ${now}::timestamptz - interval '24 hours'
    ORDER BY sent_at
    LIMIT 5000
  `
  const tokenOf = new Map<string, string>()
  for (const r of rows) for (const t of r.ticket_ids) tokenOf.set(t.id, t.token)
  if (tokenOf.size === 0) return { checked: 0, disabled: 0 }

  let receipts: Awaited<ReturnType<PushClient['getReceipts']>>
  try {
    receipts = await client.getReceipts([...tokenOf.keys()])
  } catch (err) {
    log.warn({ err }, 'push: falha ao ler recibos do Expo')
    return { checked: 0, disabled: 0 }
  }

  const gone = [...tokenOf.entries()]
    .filter(([id]) => {
      const r = receipts[id]
      return r?.status === 'error' && r.details?.error === 'DeviceNotRegistered'
    })
    .map(([, token]) => token)
  const disabled = gone.length
    ? (
        await db`UPDATE push_devices SET disabled_at = ${now}
          WHERE expo_token = ANY(${gone}) AND disabled_at IS NULL RETURNING id`
      ).length
    : 0

  const done = rows.filter((r) => r.ticket_ids.every((t) => receipts[t.id] !== undefined))
  if (done.length > 0)
    await db`UPDATE push_sends SET receipts_checked_at = ${now}
      WHERE id = ANY(${done.map((r) => r.id)}::uuid[])`
  return { checked: done.length, disabled }
}
