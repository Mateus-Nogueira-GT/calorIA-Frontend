import { type MessageKey, renderMessage } from './reengagement.messages.js'
import { addDays, daysBetween, localParts, parseClock, weekday, zonedToUtc } from './zoned-time.js'

/**
 * Motor puro do push de reengajamento (spec 2026-11-29 §2, §3, §5).
 *
 * `nextReengagementStep(state, nowUtc)` decide, para um usuário e um tick, o
 * que gravar e o que enviar. Não lê banco nem relógio: tudo vem no estado.
 * Aplica a cadência e as regras R1 (só a janela atual), R2 (entrada sem
 * passado), R3 (1 por dia local e 18 h entre pushes), R5 (app aberto há
 * pouco) e, pelo estado, R6 (qualquer passo já gravado no episódio, inclusive
 * dry_run, conta como feito).
 */

export type DeepLink = 'scanner' | 'diet_today' | 'evolution' | 'coach' | 'dashboard'

export type StepTime =
  | { kind: 'fixed'; at: string }
  /** Almoço do plano de hoje; sem plano (ou fora do horário permitido), `fallback`. */
  | { kind: 'plan_lunch'; fallback: string }
  /** Jantar do plano de hoje; senão a refeição válida mais tarde. Sem nenhuma, não sai. */
  | { kind: 'plan_meal' }
  /** Primeiro `weekday` (0 = domingo) a partir do dia nominal, até `maxDay`. */
  | { kind: 'first_weekday'; weekday: number; at: string; maxDay: number }

export type StepCondition = 'always' | 'frequent' | 'streak' | 'plan' | 'weight'

export interface CadenceStep {
  step: number
  /** Dia parado nominal (é o que R2 compara com o dia de entrada). */
  day: number
  time: StepTime
  condition: StepCondition
  deepLink: DeepLink
}

/** Todas as constantes do motor num só lugar. */
export const REENGAGEMENT_RULES = {
  cadence: [
    {
      step: 1,
      day: 1,
      time: { kind: 'plan_lunch', fallback: '12:30' },
      condition: 'frequent',
      deepLink: 'scanner',
    },
    {
      step: 2,
      day: 2,
      time: { kind: 'fixed', at: '19:00' },
      condition: 'streak',
      deepLink: 'scanner',
    },
    { step: 3, day: 3, time: { kind: 'plan_meal' }, condition: 'plan', deepLink: 'diet_today' },
    {
      step: 5,
      day: 5,
      time: { kind: 'fixed', at: '18:00' },
      condition: 'weight',
      deepLink: 'evolution',
    },
    {
      step: 7,
      day: 7,
      time: { kind: 'first_weekday', weekday: 0, at: '10:00', maxDay: 13 },
      condition: 'always',
      deepLink: 'scanner',
    },
    {
      step: 14,
      day: 14,
      time: { kind: 'fixed', at: '12:00' },
      condition: 'always',
      deepLink: 'coach',
    },
    {
      step: 30,
      day: 30,
      time: { kind: 'fixed', at: '12:00' },
      condition: 'always',
      deepLink: 'dashboard',
    },
  ] as CadenceStep[],
  /**
   * Agendador: o passo é devido se o alvo cai na janela do tick. Padrão (e
   * primeira execução): [agora − 15 min, agora). O serviço usa a janela
   * reivindicada no banco, limitada a `maxLookbackMinutes` para trás (R1).
   */
  windowMinutes: 15,
  /** Silêncio noturno: nada sai entre 21h e 8h locais. */
  quietStart: '21:00',
  quietEnd: '08:00',
  /** R3. */
  minHoursBetweenPushes: 18,
  /** R5. */
  recentlyOpenHours: 12,
  /** §3.3: registro em ≥ 4 dos 7 dias até o último registro. */
  frequentMinDays: 4,
  frequentWindowDays: 7,
  /** §3.4. */
  minStreak: 3,
  /** R7 (aplicado no serviço). */
  maxSendsPerTick: 500,
  /** Jitter dos envios dentro do tick (serviço): até 4 min, longe dos 300 s da função. */
  jitterMaxMs: 4 * 60_000,
  defaultTimezone: 'America/Sao_Paulo',
}

export type ReengagementRules = typeof REENGAGEMENT_RULES

export interface PlanMeal {
  mealType: string
  name: string
  /** time_suggestion cru ("19:30"). */
  time: string | null
  kcal: number
}

export interface ReengagementState {
  userId: string
  timezone: string
  /** Data local do último registro (§3.2) = episódio. null: nunca registrou. */
  lastRegistro: string | null
  /** Dias com registro nos 7 dias até o último registro (§3.3). */
  registroDaysInWindow: number
  streak: { current: number; lastActiveDate: string | null } | null
  /** Refeições do dia de hoje (local) do plano ativo; null sem plano. */
  planToday: PlanMeal[] | null
  weight: { latestKg: number | null; targetKg: number | null; goal: string | null }
  showNumbers: boolean
  remindersEnabled: boolean
  /** Maior last_seen_at entre os aparelhos (R5). */
  lastSeenAt: Date | null
  /** Pushes que contam para R3 (qualquer tipo): sent, dry_run e reservas. */
  recentPushes: Date[]
  /** Ponto de entrada no episódio atual (R2); null se o motor ainda não viu. */
  enrollment: { enrolledDay: number } | null
  /** Passos já gravados no episódio atual, com qualquer status (R6). */
  episodeSteps: number[]
}

export type SkipReason =
  | 'enrolled_mid_episode'
  | 'daily_cap'
  | 'recently_open'
  | 'quiet_hours'
  | 'became_active'
  | 'circuit_breaker'
  | 'no_device'

export interface ReengagementSend {
  step: number
  plannedFor: Date
  deepLink: DeepLink
  title: string
  body: string
}

export interface ReengagementDecision {
  enroll: { episodeDate: string; enrolledDay: number } | null
  skips: { step: number; reason: SkipReason; plannedFor: Date | null }[]
  send: ReengagementSend | null
}

const NOTHING: ReengagementDecision = { enroll: null, skips: [], send: null }

const HOUR = 3_600_000

function clock(value: string): number {
  const m = parseClock(value)
  if (m === null) throw new Error(`Horário inválido nas regras: ${value}`)
  return m
}

/** Horário local permitido (fora do silêncio noturno): [quietEnd, quietStart). */
export function allowed(minutes: number, rules: ReengagementRules) {
  return minutes >= clock(rules.quietEnd) && minutes < clock(rules.quietStart)
}

interface Scheduled {
  entry: CadenceStep
  date: string
  minutes: number
  vars: Record<string, string>
  message: MessageKey
}

const fmtClock = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

function chooseDietMeal(plan: PlanMeal[], rules: ReengagementRules) {
  const valid = plan
    .map((meal) => ({ meal, minutes: parseClock(meal.time) }))
    .filter((m): m is { meal: PlanMeal; minutes: number } => m.minutes !== null)
    .filter((m) => allowed(m.minutes, rules))
  const dinner = valid.find((m) => m.meal.mealType === 'dinner')
  if (dinner) return dinner
  return valid.sort((a, b) => b.minutes - a.minutes)[0] ?? null
}

/** Data, hora e texto do passo; null se a condição do passo não vale. */
function schedule(
  entry: CadenceStep,
  state: ReengagementState & { lastRegistro: string },
  rules: ReengagementRules,
): Scheduled | null {
  const nominal = addDays(state.lastRegistro, entry.day)
  const vars: Record<string, string> = {}
  let message = `step_${entry.step}` as MessageKey

  switch (entry.condition) {
    case 'frequent':
      if (state.registroDaysInWindow < rules.frequentMinDays) return null
      break
    case 'streak':
      if (!state.streak || state.streak.current < rules.minStreak) return null
      if (state.streak.lastActiveDate !== state.lastRegistro) return null
      vars.sequencia = String(state.streak.current)
      break
    case 'plan':
      if (!state.planToday || state.planToday.length === 0) return null
      break
    case 'weight': {
      const { latestKg, targetKg, goal } = state.weight
      if (latestKg === null || targetKg === null) return null
      // Objetivo com direção: perder abaixo da meta ou ganhar acima dela.
      let remaining: number
      if (goal === 'lose_weight') remaining = latestKg - targetKg
      else if (goal === 'gain_muscle' || goal === 'gain_weight') remaining = targetKg - latestKg
      else return null
      const rounded = Math.round(remaining * 10) / 10
      if (!state.showNumbers) message = 'step_5_hidden'
      else if (rounded <= 0) message = 'step_5_reached'
      else {
        message = 'step_5_remaining'
        vars.kg_faltando = rounded.toFixed(1).replace('.', ',')
      }
      break
    }
    case 'always':
      break
  }

  let date = nominal
  let minutes: number
  const t = entry.time
  switch (t.kind) {
    case 'fixed':
      minutes = clock(t.at)
      break
    case 'plan_lunch': {
      const lunch = state.planToday?.find((m) => m.mealType === 'lunch')
      const planned = parseClock(lunch?.time)
      minutes = planned !== null && allowed(planned, rules) ? planned : clock(t.fallback)
      vars.almoco_horario = fmtClock(minutes)
      break
    }
    case 'plan_meal': {
      const chosen = state.planToday ? chooseDietMeal(state.planToday, rules) : null
      if (!chosen) return null
      minutes = chosen.minutes
      vars.refeicao_nome = chosen.meal.name
      vars.refeicao_kcal = String(Math.round(chosen.meal.kcal))
      break
    }
    case 'first_weekday': {
      const shift = (t.weekday - weekday(nominal) + 7) % 7
      if (entry.day + shift > t.maxDay) return null
      date = addDays(nominal, shift)
      minutes = clock(t.at)
      break
    }
  }
  return { entry, date, minutes, vars, message }
}

/**
 * `window` é o intervalo [start, end) de alvos que este tick cobre. Sem ele,
 * [agora − 15 min, agora). O serviço passa a janela reivindicada no banco
 * (sem buracos com o jitter do agendador). Silêncio noturno, R3 e R5 usam
 * `nowUtc`, o horário real.
 */
export function nextReengagementStep(
  state: ReengagementState,
  nowUtc: Date,
  rules: ReengagementRules = REENGAGEMENT_RULES,
  window?: { start: Date; end: Date },
): ReengagementDecision {
  if (!state.remindersEnabled || state.lastRegistro === null) return NOTHING
  const s = state as ReengagementState & { lastRegistro: string }
  const tz = state.timezone
  const local = localParts(nowUtc, tz)
  const today = local.date
  const stalled = Math.max(0, daysBetween(s.lastRegistro, today))
  const lastDay = Math.max(...rules.cadence.map((c) => c.day))
  const done = new Set(state.episodeSteps)

  // R2: primeira vez que o motor vê o usuário neste episódio.
  if (!state.enrollment) {
    if (stalled > lastDay) return NOTHING // §4.6: depois do último passo, silêncio.
    return {
      enroll: { episodeDate: s.lastRegistro, enrolledDay: stalled },
      skips: rules.cadence
        .filter((c) => c.day <= stalled && !done.has(c.step))
        .map((c) => ({ step: c.step, reason: 'enrolled_mid_episode' as const, plannedFor: null })),
      send: null,
    }
  }

  const enrolledDay = state.enrollment.enrolledDay
  // Passos futuros à entrada, ainda não gravados, cuja condição vale e cuja data é hoje.
  const todays = rules.cadence
    .filter((c) => c.day > enrolledDay && !done.has(c.step))
    .map((c) => schedule(c, s, rules))
    .filter((x): x is Scheduled => x !== null && x.date === today)
  if (todays.length === 0) return NOTHING

  // R1: só o passo cujo alvo cai na janela atual.
  const windowStart = window?.start.getTime() ?? nowUtc.getTime() - rules.windowMinutes * 60_000
  const windowEnd = window?.end.getTime() ?? nowUtc.getTime()
  const due = todays
    .map((x) => ({ ...x, at: zonedToUtc(x.date, x.minutes, tz) }))
    .filter((x) => x.at.getTime() >= windowStart && x.at.getTime() < windowEnd)
  if (due.length === 0) return NOTHING

  // R3: dois passos no mesmo dia → sai o mais tardio da cadência.
  const winnerStep = Math.max(...todays.map((x) => x.entry.step))
  const skips: ReengagementDecision['skips'] = []
  const candidate = due.find((x) => x.entry.step === winnerStep)
  for (const x of due)
    if (x !== candidate) skips.push({ step: x.entry.step, reason: 'daily_cap', plannedFor: x.at })
  if (!candidate) return { enroll: null, skips, send: null }

  const skip = (reason: SkipReason): ReengagementDecision => ({
    enroll: null,
    skips: [...skips, { step: candidate.entry.step, reason, plannedFor: candidate.at }],
    send: null,
  })

  // Silêncio noturno também na hora do envio (alvo 20h50 avaliado às 21h02).
  if (!allowed(local.minutes, rules)) return skip('quiet_hours')

  // R3: 1 push por dia local e pelo menos 18 h entre dois quaisquer.
  const minGap = rules.minHoursBetweenPushes * HOUR
  const capped = state.recentPushes.some(
    (p) => nowUtc.getTime() - p.getTime() < minGap || localParts(p, tz).date === today,
  )
  if (capped) return skip('daily_cap')

  // R5: app aberto nas últimas 12 h → pula (e não remarca: o passo fica gravado).
  if (
    state.lastSeenAt &&
    nowUtc.getTime() - state.lastSeenAt.getTime() < rules.recentlyOpenHours * HOUR
  )
    return skip('recently_open')

  const text = renderMessage(
    candidate.message,
    candidate.vars,
    `${state.userId}|${s.lastRegistro}|${candidate.entry.step}`,
  )
  return {
    enroll: null,
    skips,
    send: {
      step: candidate.entry.step,
      plannedFor: candidate.at,
      deepLink: candidate.entry.deepLink,
      title: text.title,
      body: text.body,
    },
  }
}
