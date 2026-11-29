import { describe, expect, it } from 'vitest'
import {
  type PlanMeal,
  REENGAGEMENT_RULES,
  type ReengagementDecision,
  type ReengagementRules,
  type ReengagementState,
  nextReengagementStep,
} from './reengagement.engine.js'
import { MESSAGE_TEMPLATES, renderMessage } from './reengagement.messages.js'

/**
 * Motor puro do reengajamento (spec 2026-11-29 §2, §3, §5). Referência: último
 * registro em 20/11/2026 (sexta). Dia N = 20/11 + N. São Paulo = UTC−3 (sem
 * horário de verão), Manaus = UTC−4, Lisboa = UTC+0 em novembro, UTC+1 em julho.
 */

const PLAN: PlanMeal[] = [
  { mealType: 'breakfast', name: 'Café da manhã', time: '07:00', kcal: 380 },
  { mealType: 'lunch', name: 'Almoço', time: '12:00', kcal: 650 },
  { mealType: 'dinner', name: 'Jantar', time: '19:30', kcal: 520 },
]

function base(over: Partial<ReengagementState> = {}): ReengagementState {
  return {
    userId: '0b6f0c8e-6d1a-4c8e-9a43-2f7d3a9b1c55',
    timezone: 'America/Sao_Paulo',
    lastRegistro: '2026-11-20',
    registroDaysInWindow: 5,
    streak: { current: 6, lastActiveDate: '2026-11-20' },
    planToday: null,
    weight: { latestKg: 72.3, targetKg: 69.1, goal: 'lose_weight' },
    showNumbers: false,
    remindersEnabled: true,
    lastSeenAt: null,
    recentPushes: [],
    enrollment: { enrolledDay: 0 },
    episodeSteps: [],
    ...over,
  }
}

const utc = (iso: string) => new Date(iso)
const run = (state: ReengagementState, nowIso: string, rules?: ReengagementRules) =>
  nextReengagementStep(state, utc(nowIso), rules)
const sent = (d: ReengagementDecision) => d.send?.step ?? null

/** Simula ticks de 15 em 15 min aplicando as decisões ao estado. Devolve os envios. */
function simulate(
  start: ReengagementState,
  fromIso: string,
  toIso: string,
  rules?: ReengagementRules,
) {
  let state = { ...start, episodeSteps: [...start.episodeSteps], recentPushes: [] as Date[] }
  const sends: { step: number; at: string }[] = []
  const skips: { step: number; reason: string }[] = []
  for (let t = utc(fromIso).getTime(); t <= utc(toIso).getTime(); t += 15 * 60_000) {
    const now = new Date(t)
    const d = nextReengagementStep(state, now, rules)
    if (d.enroll) state = { ...state, enrollment: { enrolledDay: d.enroll.enrolledDay } }
    for (const s of d.skips) {
      skips.push({ step: s.step, reason: s.reason })
      state.episodeSteps.push(s.step)
    }
    if (d.send) {
      sends.push({ step: d.send.step, at: now.toISOString() })
      state.episodeSteps.push(d.send.step)
      state.recentPushes = [...state.recentPushes, now]
    }
  }
  return { sends, skips, state }
}

describe('cadência (§2, §3)', () => {
  it.each([
    // [caso, estado, agora (UTC), passo esperado]
    ['dia 1 sem plano: 12h30', {}, '2026-11-21T15:45:00Z', 1],
    ['dia 1 com plano: horário do almoço (12h00)', { planToday: PLAN }, '2026-11-21T15:15:00Z', 1],
    ['dia 2: 19h', {}, '2026-11-22T22:15:00Z', 2],
    ['dia 3: jantar do plano (19h30)', { planToday: PLAN }, '2026-11-23T22:45:00Z', 3],
    ['dia 5: 18h', {}, '2026-11-25T21:15:00Z', 5],
    ['dia 7: primeiro domingo às 10h a partir do dia 7 (dia 9)', {}, '2026-11-29T13:15:00Z', 7],
    ['dia 14: 12h', {}, '2026-12-04T15:15:00Z', 14],
    ['dia 30: 12h', {}, '2026-12-20T15:15:00Z', 30],
  ] as const)('%s', (_name, over, now, step) => {
    expect(sent(run(base(over as Partial<ReengagementState>), now))).toBe(step)
  })

  it('cada passo abre a tela do contrato (deep_link)', () => {
    const cases: [Partial<ReengagementState>, string, string][] = [
      [{}, '2026-11-21T15:45:00Z', 'scanner'],
      [{}, '2026-11-22T22:15:00Z', 'scanner'],
      [{ planToday: PLAN }, '2026-11-23T22:45:00Z', 'diet_today'],
      [{}, '2026-11-25T21:15:00Z', 'evolution'],
      [{}, '2026-11-29T13:15:00Z', 'scanner'],
      [{}, '2026-12-04T15:15:00Z', 'coach'],
      [{}, '2026-12-20T15:15:00Z', 'dashboard'],
    ]
    for (const [over, now, link] of cases) expect(run(base(over), now).send?.deepLink).toBe(link)
  })

  it('plannedFor é o horário alvo em UTC', () => {
    expect(run(base(), '2026-11-22T22:15:00Z').send?.plannedFor.toISOString()).toBe(
      '2026-11-22T22:00:00.000Z',
    )
  })

  describe('dia 1', () => {
    it('almoço do plano antes das 8h ou no silêncio noturno → 12h30', () => {
      for (const time of ['07:00', '21:30', 'sem hora']) {
        const plan = [{ mealType: 'lunch', name: 'Almoço', time, kcal: 600 }]
        expect(sent(run(base({ planToday: plan }), '2026-11-21T15:45:00Z'))).toBe(1)
      }
    })
    it('quem não registra com frequência (3 de 7 dias) não recebe; a cadência segue no dia 2', () => {
      const s = base({ registroDaysInWindow: 3 })
      expect(sent(run(s, '2026-11-21T15:45:00Z'))).toBeNull()
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBe(2)
    })
    it('4 de 7 dias basta', () => {
      expect(sent(run(base({ registroDaysInWindow: 4 }), '2026-11-21T15:45:00Z'))).toBe(1)
    })
  })

  describe('dia 2 (sequência)', () => {
    it('texto diz a sequência que parou ontem', () => {
      expect(run(base(), '2026-11-22T22:15:00Z').send?.body).toContain('6 dias')
    })
    it('sequência < 3 → não sai', () => {
      const s = base({ streak: { current: 2, lastActiveDate: '2026-11-20' } })
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBeNull()
    })
    it('sequência de outro episódio (last_active_date ≠ último registro) → não sai', () => {
      const s = base({ streak: { current: 6, lastActiveDate: '2026-11-18' } })
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBeNull()
      expect(sent(run(base({ streak: null }), '2026-11-22T22:15:00Z'))).toBeNull()
    })
  })

  describe('dia 3 (plano)', () => {
    it('texto traz a refeição e as kcal', () => {
      const body = run(base({ planToday: PLAN }), '2026-11-23T22:45:00Z').send?.body ?? ''
      expect(body).toContain('Jantar')
      expect(body).toContain('520')
    })
    it('prefere o jantar mesmo com refeição mais tarde', () => {
      const plan = [
        { mealType: 'dinner', name: 'Jantar', time: '18:00', kcal: 520 },
        { mealType: 'supper', name: 'Ceia', time: '20:00', kcal: 200 },
      ]
      const d = run(base({ planToday: plan }), '2026-11-23T21:15:00Z')
      expect(d.send?.body).toContain('Jantar')
    })
    it('sem plano ativo → não sai', () => {
      expect(sent(run(base(), '2026-11-23T22:45:00Z'))).toBeNull()
    })
    it('jantar antes das 8h ou depois das 21h é ignorado: vale a refeição válida mais tarde', () => {
      for (const time of ['06:30', '22:00']) {
        const plan = [
          { mealType: 'lunch', name: 'Almoço', time: '12:00', kcal: 650 },
          { mealType: 'dinner', name: 'Jantar', time, kcal: 520 },
        ]
        const d = run(base({ planToday: plan }), '2026-11-23T15:15:00Z')
        expect(d.send?.step).toBe(3)
        expect(d.send?.body).toContain('Almoço')
      }
    })
    it('plano só com refeições antes das 8h → não sai', () => {
      const plan = [{ mealType: 'breakfast', name: 'Café', time: '07:00', kcal: 300 }]
      expect(sent(run(base({ planToday: plan }), '2026-11-23T10:15:00Z'))).toBeNull()
    })
  })

  describe('dia 5 (meta de peso)', () => {
    const now = '2026-11-25T21:15:00Z'
    it('com números ligados: "Faltam 3,2 kg"', () => {
      expect(run(base({ showNumbers: true }), now).send?.body).toContain('3,2 kg')
    })
    it('com números desligados (padrão): sem peso nem kg', () => {
      const body = run(base(), now).send?.body ?? ''
      expect(body).toMatch(/evolução/)
      expect(body).not.toMatch(/kg|\d/)
    })
    it('meta atingida: "Você chegou na sua meta" / sem números', () => {
      const s = base({
        showNumbers: true,
        weight: { latestKg: 68.9, targetKg: 69.1, goal: 'lose_weight' },
      })
      const body = run(s, now).send?.body ?? ''
      expect(body).toMatch(/meta/i)
      expect(body).not.toMatch(/kg/)
    })
    it('ganho: abaixo da meta conta o que falta', () => {
      const s = base({
        showNumbers: true,
        weight: { latestKg: 60, targetKg: 65, goal: 'gain_muscle' },
      })
      expect(run(s, now).send?.body).toContain('5,0 kg')
    })
    it.each([
      ['sem meta', { latestKg: 72.3, targetKg: null, goal: 'lose_weight' }],
      ['sem peso registrado', { latestKg: null, targetKg: 69, goal: 'lose_weight' }],
      ['objetivo sem direção (manter)', { latestKg: 72.3, targetKg: 69, goal: 'maintain' }],
      ['sem objetivo', { latestKg: 72.3, targetKg: 69, goal: null }],
    ] as const)('%s → não sai', (_n, weight) => {
      expect(sent(run(base({ weight: { ...weight } }), now))).toBeNull()
    })
  })

  describe('dia 7 (domingo)', () => {
    it('no próprio dia 7 (sexta) não sai', () => {
      expect(sent(run(base(), '2026-11-27T13:15:00Z'))).toBeNull()
    })
    it('dia 7 que já é domingo sai no próprio dia', () => {
      const s = base({ lastRegistro: '2026-11-22', streak: null })
      expect(sent(run(s, '2026-11-29T13:15:00Z'))).toBe(7)
    })
    it('dia 7 numa segunda: o domingo é o dia 13', () => {
      const s = base({ lastRegistro: '2026-11-16', streak: null })
      expect(sent(run(s, '2026-11-29T13:15:00Z'))).toBe(7)
    })
  })

  it('depois do dia 30: silêncio, sem ponto de entrada', () => {
    const d = run(base({ enrollment: null }), '2026-12-30T15:15:00Z')
    expect(d).toEqual({ enroll: null, skips: [], send: null })
    expect(sent(run(base(), '2026-12-21T15:15:00Z'))).toBeNull()
  })

  it('quem nunca registrou ou desligou os lembretes fica de fora', () => {
    expect(run(base({ lastRegistro: null }), '2026-11-22T22:15:00Z')).toEqual({
      enroll: null,
      skips: [],
      send: null,
    })
    expect(sent(run(base({ remindersEnabled: false }), '2026-11-22T22:15:00Z'))).toBeNull()
  })

  describe('fuso (§3.5)', () => {
    it('Manaus: 19h local = 23h UTC; às 19h de São Paulo nada sai', () => {
      const s = base({ timezone: 'America/Manaus' })
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBeNull()
      expect(sent(run(s, '2026-11-22T23:15:00Z'))).toBe(2)
    })
    it('Lisboa (inverno, UTC+0): 19h local = 19h UTC', () => {
      const s = base({ timezone: 'Europe/Lisbon' })
      expect(sent(run(s, '2026-11-22T19:15:00Z'))).toBe(2)
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBeNull()
    })
    it('Lisboa (verão, UTC+1): 19h local = 18h UTC', () => {
      const s = base({
        timezone: 'Europe/Lisbon',
        lastRegistro: '2026-07-10',
        streak: { current: 4, lastActiveDate: '2026-07-10' },
      })
      expect(sent(run(s, '2026-07-12T18:15:00Z'))).toBe(2)
      expect(sent(run(s, '2026-07-12T19:15:00Z'))).toBeNull()
    })
    it('o dia parado é contado na data local: 12h30 de Lisboa no dia 1 são 9h30 em São Paulo', () => {
      expect(sent(run(base({ timezone: 'Europe/Lisbon' }), '2026-11-21T12:45:00Z'))).toBe(1)
      expect(sent(run(base(), '2026-11-21T12:45:00Z'))).toBeNull()
    })
  })

  describe('janela de 15 minutos [agora − 15 min, agora)', () => {
    // Alvo: dia 2, 19h SP = 22:00Z.
    it.each([
      ['no próprio horário (fim aberto)', '2026-11-22T22:00:00Z', null],
      ['1 min depois', '2026-11-22T22:01:00Z', 2],
      ['15 min depois (início fechado)', '2026-11-22T22:15:00Z', 2],
      ['15 min e 1 s depois', '2026-11-22T22:15:01Z', null],
      ['1 h depois', '2026-11-22T23:00:00Z', null],
      ['antes', '2026-11-22T21:50:00Z', null],
    ] as const)('%s', (_n, now, step) => {
      expect(sent(run(base(), now))).toBe(step)
    })
  })

  describe('janela explícita (tick com jitter do agendador)', () => {
    const win = (start: string, end: string) => ({ start: utc(start), end: utc(end) })
    it('alvo dentro de [início, fim) sai, mesmo com a janela maior que 15 min', () => {
      const d = nextReengagementStep(
        base(),
        utc('2026-11-22T22:28:00Z'),
        REENGAGEMENT_RULES,
        win('2026-11-22T21:46:00Z', '2026-11-22T22:28:00Z'),
      )
      expect(sent(d)).toBe(2)
    })
    it('alvo antes do início da janela não sai, mesmo a menos de 15 min de agora', () => {
      const d = nextReengagementStep(
        base(),
        utc('2026-11-22T22:05:00Z'),
        REENGAGEMENT_RULES,
        win('2026-11-22T22:01:00Z', '2026-11-22T22:05:00Z'),
      )
      expect(d.send).toBeNull()
    })
    it('janela vazia não faz nada', () => {
      const d = nextReengagementStep(
        base(),
        utc('2026-11-22T22:05:00Z'),
        REENGAGEMENT_RULES,
        win('2026-11-22T22:05:00Z', '2026-11-22T22:05:00Z'),
      )
      expect(d.send).toBeNull()
    })
  })

  describe('silêncio noturno 21h–8h (§3.5)', () => {
    it('alvo às 20h50 avaliado às 21h02 não sai (registrado como quiet_hours)', () => {
      const plan = [{ mealType: 'dinner', name: 'Jantar', time: '20:50', kcal: 500 }]
      const d = run(base({ planToday: plan }), '2026-11-24T00:02:00Z')
      expect(d.send).toBeNull()
      expect(d.skips).toEqual([expect.objectContaining({ step: 3, reason: 'quiet_hours' })])
    })
    it('alvo às 20h45 avaliado às 20h55 sai', () => {
      const plan = [{ mealType: 'dinner', name: 'Jantar', time: '20:45', kcal: 500 }]
      expect(sent(run(base({ planToday: plan }), '2026-11-23T23:55:00Z'))).toBe(3)
    })
  })
})

describe('regras contra flood (§5)', () => {
  describe('R1: nada atrasado', () => {
    it('tick fora da janela devolve nada', () => {
      expect(run(base(), '2026-11-22T20:00:00Z')).toEqual({ enroll: null, skips: [], send: null })
    })
    it('o dia 2 de ontem que não saiu não sai hoje', () => {
      // Dia 3, 19h15 SP, sem plano: só o dia 2 poderia "sobrar".
      for (let h = 11; h <= 23; h++) {
        const now = `2026-11-23T${String(h).padStart(2, '0')}:15:00Z`
        expect(run(base(), now).send).toBeNull()
      }
    })
    it('simulação de um dia inteiro sem o passo do dia: nenhum envio', () => {
      const { sends } = simulate(base(), '2026-11-23T03:00:00Z', '2026-11-24T02:45:00Z')
      expect(sends).toEqual([])
    })
  })

  describe('R2: entrada sem passado', () => {
    it('entrada no dia 10: dias 1–7 viram enrolled_mid_episode e nada sai antes do dia 14', () => {
      const d = run(base({ enrollment: null }), '2026-11-30T15:00:00Z')
      expect(d.enroll).toEqual({ episodeDate: '2026-11-20', enrolledDay: 10 })
      expect(d.skips.map((s) => [s.step, s.reason])).toEqual([
        [1, 'enrolled_mid_episode'],
        [2, 'enrolled_mid_episode'],
        [3, 'enrolled_mid_episode'],
        [5, 'enrolled_mid_episode'],
        [7, 'enrolled_mid_episode'],
      ])
      expect(d.send).toBeNull()
      const { sends } = simulate(
        base({ enrollment: null, planToday: PLAN }),
        '2026-11-30T15:00:00Z',
        '2026-12-05T02:45:00Z',
      )
      expect(sends).toEqual([{ step: 14, at: '2026-12-04T15:15:00.000Z' }])
    })
    it('mesmo sem as linhas de skip, enrolled_day impede os passos ≤ entrada', () => {
      const s = base({ enrollment: { enrolledDay: 10 }, lastRegistro: '2026-11-22', streak: null })
      // Estado artificial (entrada no dia 10, hoje = dia 7, domingo): o passo 7
      // tem dia nominal ≤ entrada e não sai.
      expect(sent(run(s, '2026-11-29T13:15:00Z'))).toBeNull()
    })
    it('passo do próprio dia de entrada não sai mesmo sem a linha de skip', () => {
      const s = base({ enrollment: { enrolledDay: 2 }, episodeSteps: [] })
      expect(sent(run(s, '2026-11-22T22:15:00Z'))).toBeNull()
    })
    it('entrada no dia 3 antes das 19h: o dia 3 não sai; o próximo é o dia 5', () => {
      const plan = [{ mealType: 'dinner', name: 'Jantar', time: '19:00', kcal: 520 }]
      const first = run(base({ enrollment: null, planToday: plan }), '2026-11-23T13:00:00Z')
      expect(first.enroll).toEqual({ episodeDate: '2026-11-20', enrolledDay: 3 })
      expect(first.skips.map((s) => s.step)).toEqual([1, 2, 3])
      const { sends } = simulate(
        base({ enrollment: null, planToday: plan }),
        '2026-11-23T13:00:00Z',
        '2026-11-26T02:45:00Z',
      )
      expect(sends).toEqual([{ step: 5, at: '2026-11-25T21:15:00.000Z' }])
    })
    it('regime normal: registro hoje entra no dia 0 e o dia 1 sai amanhã no almoço', () => {
      const s = base({ enrollment: null, lastRegistro: '2026-11-20' })
      const first = run(s, '2026-11-20T23:00:00Z')
      expect(first.enroll).toEqual({ episodeDate: '2026-11-20', enrolledDay: 0 })
      expect(first.skips).toEqual([])
      const { sends } = simulate(s, '2026-11-20T23:00:00Z', '2026-11-23T02:45:00Z')
      expect(sends).toEqual([
        { step: 1, at: '2026-11-21T15:45:00.000Z' },
        { step: 2, at: '2026-11-22T22:15:00.000Z' },
      ])
    })
    it('o passo 7 é pulado pela entrada no dia 7 ou depois, qualquer que seja o domingo', () => {
      const d = run(base({ enrollment: null, lastRegistro: '2026-11-20' }), '2026-11-27T13:00:00Z')
      expect(d.skips.map((s) => s.step)).toContain(7)
    })
  })

  describe('R3: 1 push por dia local e 18 h entre dois', () => {
    it('dois passos no mesmo dia: sai o mais tardio da cadência, o outro vira daily_cap', () => {
      const rules: ReengagementRules = {
        ...REENGAGEMENT_RULES,
        cadence: REENGAGEMENT_RULES.cadence.map((c) =>
          c.step === 3
            ? { ...c, day: 3, time: { kind: 'fixed', at: '12:00' }, condition: 'always' }
            : c.step === 5
              ? { ...c, day: 3, time: { kind: 'fixed', at: '18:00' } }
              : c,
        ),
      }
      const noon = run(base(), '2026-11-23T15:15:00Z', rules)
      expect(noon.send).toBeNull()
      expect(noon.skips).toEqual([expect.objectContaining({ step: 3, reason: 'daily_cap' })])
      const { sends, skips } = simulate(
        base(),
        '2026-11-23T03:00:00Z',
        '2026-11-24T02:45:00Z',
        rules,
      )
      expect(sends).toEqual([{ step: 5, at: '2026-11-23T21:15:00.000Z' }])
      expect(skips).toEqual([{ step: 3, reason: 'daily_cap' }])
    })
    it('um push há 10 h → nenhum envio (daily_cap)', () => {
      const d = run(base({ recentPushes: [utc('2026-11-22T12:15:00Z')] }), '2026-11-22T22:15:00Z')
      expect(d.send).toBeNull()
      expect(d.skips).toEqual([expect.objectContaining({ step: 2, reason: 'daily_cap' })])
    })
    it('push de ontem dentro do intervalo mínimo (outro dia local) também bloqueia', () => {
      // 23h SP do dia 21 → 19h15 SP do dia 22 = 20h15; com 21h de intervalo mínimo, bloqueia.
      const rules = { ...REENGAGEMENT_RULES, minHoursBetweenPushes: 21 }
      const d = run(
        base({ recentPushes: [utc('2026-11-22T02:00:00Z')] }),
        '2026-11-22T22:15:00Z',
        rules,
      )
      expect(d.send).toBeNull()
    })
    it('push de ontem há 20 h não bloqueia', () => {
      const d = run(base({ recentPushes: [utc('2026-11-22T02:00:00Z')] }), '2026-11-22T22:15:00Z')
      expect(sent(d)).toBe(2)
    })
    it('push no mesmo dia local (ex.: social, no futuro) bloqueia mesmo com o limite de horas menor', () => {
      const rules = { ...REENGAGEMENT_RULES, minHoursBetweenPushes: 1 }
      const d = run(
        base({ recentPushes: [utc('2026-11-22T12:00:00Z')] }),
        '2026-11-22T22:15:00Z',
        rules,
      )
      expect(d.skips).toEqual([expect.objectContaining({ step: 2, reason: 'daily_cap' })])
    })
  })

  describe('R5: quem está usando o app não recebe', () => {
    it('last_seen_at há 3 h → recently_open, e o passo não é remarcado', () => {
      const s = base({ lastSeenAt: utc('2026-11-22T19:00:00Z') })
      const d = run(s, '2026-11-22T22:15:00Z')
      expect(d.send).toBeNull()
      expect(d.skips).toEqual([expect.objectContaining({ step: 2, reason: 'recently_open' })])
      const { sends } = simulate(s, '2026-11-22T22:15:00Z', '2026-11-23T02:45:00Z')
      expect(sends).toEqual([])
    })
    it('last_seen_at há 13 h → sai', () => {
      expect(
        sent(run(base({ lastSeenAt: utc('2026-11-22T09:00:00Z') }), '2026-11-22T22:15:00Z')),
      ).toBe(2)
    })
  })

  describe('R6: dry_run conta como feito', () => {
    it('passo gravado como dry_run (ou qualquer outro status) não sai de novo', () => {
      expect(sent(run(base({ episodeSteps: [2] }), '2026-11-22T22:15:00Z'))).toBeNull()
    })
  })
})

describe('mensagens (§6)', () => {
  it('todas as variações: título curto, corpo até 110 caracteres, sem variável sobrando', () => {
    const vars = {
      almoco_horario: '12:30',
      refeicao_nome: 'Café da manhã reforçado',
      refeicao_kcal: '1250',
      sequencia: '120',
      kg_faltando: '123,4',
    }
    let count = 0
    for (const [key, variations] of Object.entries(MESSAGE_TEMPLATES)) {
      expect(variations.length, key).toBeGreaterThanOrEqual(2)
      expect(variations.length, key).toBeLessThanOrEqual(3)
      for (const v of variations) {
        const title = v.title.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k as keyof typeof vars])
        const body = v.body.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k as keyof typeof vars])
        expect(title.length, title).toBeLessThanOrEqual(40)
        expect(body.length, body).toBeLessThanOrEqual(110)
        expect(`${title}${body}`).not.toMatch(/[{}]|undefined/)
        count++
      }
    }
    expect(count).toBeGreaterThan(10)
  })

  it('a variação é determinística por usuário, episódio e passo, e varia entre usuários', () => {
    const a = renderMessage('step_14', {}, 'user-a|2026-11-20|14')
    expect(renderMessage('step_14', {}, 'user-a|2026-11-20|14')).toEqual(a)
    const bodies = new Set<string>()
    for (let i = 0; i < 40; i++)
      bodies.add(renderMessage('step_14', {}, `user-${i}|2026-11-20|14`).body)
    expect(bodies.size).toBe(MESSAGE_TEMPLATES.step_14.length)
  })

  it('o mesmo estado gera a mesma mensagem (testes estáveis)', () => {
    const one = run(base(), '2026-11-22T22:15:00Z').send
    const two = run(base(), '2026-11-22T22:15:00Z').send
    expect(one).toEqual(two)
  })
})
