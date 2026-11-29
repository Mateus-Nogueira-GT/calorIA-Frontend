import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pushContract } from '../../shared/testing/push-contract.js'
import {
  createPushUser,
  pushTestDb,
  pushTestUrl,
  resetPushSchema,
} from '../../shared/testing/push-schema.js'
import type { ExpoMessage, ExpoTicket, PushClient } from './push.client.js'
import { REENGAGEMENT_RULES } from './reengagement.engine.js'
import {
  type TickConfig,
  type TickDeps,
  processPushReceipts,
  runReengagementTick,
} from './reengagement.service.js'
import { addDays } from './zoned-time.js'

/**
 * Tick do reengajamento contra PostgreSQL real e um cliente Expo falso (A4).
 * São Paulo = UTC−3. Ticks de 15 em 15 minutos com relógio controlado.
 */
// Cada teste simula até 24 h de ticks de 15 min (~96 ticks) e cada tick lê
// pg_timezone_names (50–130 ms por leitura): o limite padrão de 5 s estoura, e o
// tick que fica rodando contamina o teste seguinte. Em produção é 1 tick a cada 15 min.
vi.setConfig({ testTimeout: 120_000 })
;(pushTestUrl ? describe : describe.skip)('reengajamento / tick em PostgreSQL real', () => {
  const db = pushTestDb(8)
  const silent = { info: () => {}, warn: () => {}, error: () => {} }

  beforeAll(() => resetPushSchema(db))
  beforeEach(async () => {
    await db`TRUNCATE push_tick_state, push_sends, push_enrollments, push_devices, meals, weight_entries, diets, auth.users CASCADE`
  })
  afterAll(async () => {
    await db.end()
  })

  /** Cliente falso: grava as mensagens; `respond` decide tickets ou falha. */
  function fakeClient(
    respond: (messages: ExpoMessage[]) => ExpoTicket[] | Promise<ExpoTicket[]> = (m) =>
      m.map(() => ({ status: 'ok', id: randomUUID() })),
  ) {
    const batches: ExpoMessage[][] = []
    const client: PushClient = {
      async send(messages) {
        batches.push(messages)
        return respond(messages)
      },
      async getReceipts() {
        return {}
      },
    }
    return { client, batches, messages: () => batches.flat() }
  }

  /** Relógio e sleep controlados: o sleep avança o relógio. */
  function clock(startIso: string) {
    let t = new Date(startIso).getTime()
    const sleeps: number[] = []
    return {
      now: () => new Date(t),
      set: (iso: string) => {
        t = new Date(iso).getTime()
      },
      advance: (ms: number) => {
        t += ms
      },
      sleep: async (ms: number) => {
        sleeps.push(ms)
        t += ms
      },
      sleeps,
    }
  }

  const realSend: TickConfig = {
    enabled: true,
    dryRun: false,
    allowlist: null,
    maxSends: 500,
    maxLookbackMinutes: 30,
  }

  function deps(
    c: ReturnType<typeof clock>,
    client: PushClient,
    config: Partial<TickConfig> = {},
    over: Partial<TickDeps> = {},
  ): TickDeps {
    return {
      db,
      log: silent,
      client,
      config: { ...realSend, ...config },
      now: c.now,
      sleep: c.sleep,
      ...over,
    }
  }

  /**
   * Usuário com aparelho, último registro em `last` (refeições em 5 dias até ele:
   * registra com frequência), sequência 6, peso 72,3 e meta 69,1 (perder peso).
   */
  async function stalledUser(last: string, opts: { tz?: string; seenAt?: string } = {}) {
    const id = randomUUID()
    await createPushUser(db, id)
    for (let i = 0; i < 5; i++)
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES (${id}, 'lunch', ${addDays(last, -i)})`
    await db`UPDATE streaks SET current_streak = 6, last_active_date = ${last} WHERE user_id = ${id}`
    await db`UPDATE profiles SET goal = 'lose_weight', target_weight_kg = 69.1 WHERE id = ${id}`
    await db`INSERT INTO weight_entries(user_id, date, weight_kg, created_at)
      VALUES (${id}, ${addDays(last, -4)}, 72.3, ${`${addDays(last, -4)}T12:00:00Z`})`
    await db`INSERT INTO push_devices(user_id, expo_token, platform, timezone, last_seen_at)
      VALUES (${id}, ${`ExponentPushToken[${id}]`}, 'ios', ${opts.tz ?? 'America/Sao_Paulo'},
        ${opts.seenAt ?? '2026-01-01T00:00:00Z'})`
    return id
  }

  const sends = () =>
    db<
      {
        user_id: string
        step: number
        status: string
        reason: string | null
        sent_at: Date | null
      }[]
    >`
      SELECT user_id, step, status, reason, sent_at FROM push_sends ORDER BY sent_at NULLS FIRST`

  async function ticks(
    c: ReturnType<typeof clock>,
    client: PushClient,
    fromIso: string,
    toIso: string,
    config: Partial<TickConfig> = {},
  ) {
    for (let t = new Date(fromIso).getTime(); t <= new Date(toIso).getTime(); t += 15 * 60_000) {
      c.set(new Date(t).toISOString())
      await runReengagementTick(deps(c, client, config))
    }
  }

  it('lançamento: base espalhada nos dias 1–40, só passos futuros e no máximo 1 push por dia', async () => {
    const today = '2026-11-22' // domingo
    const users = new Map<string, number>()
    for (let d = 1; d <= 40; d++) users.set(await stalledUser(addDays(today, -d)), d)
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z') // 19h15 SP: janela do dia 2.

    const first = await runReengagementTick(deps(c, fake.client))
    expect(fake.messages()).toHaveLength(0)
    expect(first.sent).toBe(0)
    const enrollments = await db<{ user_id: string; enrolled_day: number }[]>`
      SELECT user_id, enrolled_day FROM push_enrollments`
    expect(enrollments).toHaveLength(30) // depois do dia 30, silêncio
    for (const e of enrollments) expect(e.enrolled_day).toBe(users.get(e.user_id))
    for (const s of await sends()) {
      expect(s.status).toBe('skipped')
      expect(s.reason).toBe('enrolled_mid_episode')
      expect(s.step).toBeLessThanOrEqual(users.get(s.user_id) ?? 0)
    }

    // Segundo tick na mesma janela: nada novo.
    const before = (await sends()).length
    c.set('2026-11-22T22:20:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.messages()).toHaveLength(0)
    expect(await sends()).toHaveLength(before)

    // Três dias de ticks: os passos futuros saem, nunca os ≤ entrada.
    await ticks(c, fake.client, '2026-11-22T22:30:00Z', '2026-11-26T02:45:00Z')
    const delivered = (await sends()).filter((s) => s.status === 'sent')
    expect(delivered.length).toBeGreaterThan(5)
    const perUserDay = new Map<string, Date[]>()
    for (const s of delivered) {
      expect(s.step).toBeGreaterThan(users.get(s.user_id) ?? 99)
      const list = perUserDay.get(s.user_id) ?? []
      list.push(s.sent_at as Date)
      perUserDay.set(s.user_id, list)
    }
    for (const list of perUserDay.values()) {
      const days = list.map((d) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10))
      expect(new Set(days).size).toBe(days.length)
      for (let i = 1; i < list.length; i++)
        expect(list[i].getTime() - list[i - 1].getTime()).toBeGreaterThanOrEqual(18 * 3_600_000)
    }
    // Uma mensagem por envio; nenhum usuário recebeu o mesmo passo duas vezes.
    expect(fake.messages()).toHaveLength(delivered.length)
  }, 120_000)

  it('regime normal: entra no dia 0 e recebe o dia 1 no almoço e o dia 2 às 19h', async () => {
    const user = await stalledUser('2026-11-20')
    const fake = fakeClient()
    const c = clock('2026-11-20T23:00:00Z')
    await ticks(c, fake.client, '2026-11-20T23:00:00Z', '2026-11-23T02:45:00Z')
    const rows = (await sends()).filter((s) => s.user_id === user)
    expect(rows.map((r) => [r.step, r.status])).toEqual([
      [1, 'sent'],
      [2, 'sent'],
    ])
  }, 60_000)

  it('retomada: agendador parado por 2 dias não recupera passos perdidos (R1)', async () => {
    const user = await stalledUser('2026-11-20')
    const fake = fakeClient()
    const c = clock('2026-11-20T23:00:00Z')
    await runReengagementTick(deps(c, fake.client)) // entra no dia 0
    // Agendador fora nos dias 1 e 2; volta no dia 3.
    await ticks(c, fake.client, '2026-11-23T03:00:00Z', '2026-11-24T02:45:00Z')
    expect(fake.messages()).toHaveLength(0)
    expect((await sends()).filter((s) => s.user_id === user)).toHaveLength(0)
    // Dia 5 às 18h: o próximo passo sai normalmente.
    c.set('2026-11-25T21:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.messages().map((m) => m.data.step)).toEqual([5])
  })

  it('R4: registro feito durante a espera do jitter → became_active, sem envio', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    const sleep = async (ms: number) => {
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES (${user}, 'dinner', '2026-11-22')`
      await c.sleep(ms)
    }
    await runReengagementTick(deps(c, fake.client, {}, { sleep }))
    expect(fake.messages()).toHaveLength(0)
    expect(await sends()).toEqual([
      expect.objectContaining({ step: 2, status: 'skipped', reason: 'became_active' }),
    ])
  })

  it('R4: lembretes desligados durante a espera → became_active', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    const sleep = async (ms: number) => {
      await db`UPDATE profiles SET push_reminders_enabled = false WHERE id = ${user}`
      await c.sleep(ms)
    }
    await runReengagementTick(deps(c, fake.client, {}, { sleep }))
    expect(fake.messages()).toHaveLength(0)
    expect((await sends())[0]).toMatchObject({ status: 'skipped', reason: 'became_active' })
  })

  it('R7: PUSH_TICK_MAX_SENDS=2 com 3 elegíveis → zero envios e três circuit_breaker', async () => {
    const errors: unknown[] = []
    for (let i = 0; i < 3; i++) {
      const u = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
    }
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    const result = await runReengagementTick(
      deps(
        c,
        fake.client,
        { maxSends: 2 },
        {
          log: { ...silent, error: (obj: unknown) => errors.push(obj) },
        },
      ),
    )
    expect(result.status).toBe('circuit_breaker')
    expect(fake.batches).toHaveLength(0)
    const rows = await sends()
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r).toMatchObject({ status: 'skipped', reason: 'circuit_breaker' })
    expect(JSON.stringify(errors)).toContain('3')
  })

  it('R6: dry-run grava dry_run sem chamar o Expo; o envio real depois não reenvia', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const fake = fakeClient()
    const c = clock('2026-11-21T15:45:00Z') // dia 1, 12h45 SP
    await runReengagementTick(deps(c, fake.client, { dryRun: true }))
    expect(fake.batches).toHaveLength(0)
    expect(await sends()).toEqual([expect.objectContaining({ step: 1, status: 'dry_run' })])
    // Liga o envio real na mesma janela e nos dias seguintes.
    c.set('2026-11-21T15:50:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.batches).toHaveLength(0)
    // dry_run conta para R3 também: o dia 2 (30 h depois) sai normalmente.
    c.set('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.messages().map((m) => m.data.step)).toEqual([2])
  })

  it('concorrência: dois ticks simultâneos não duplicam envios', async () => {
    for (let i = 0; i < 5; i++) {
      const u = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
    }
    const fake = fakeClient()
    const c1 = clock('2026-11-22T22:15:00Z')
    const c2 = clock('2026-11-22T22:15:00Z')
    await Promise.all([
      runReengagementTick(deps(c1, fake.client)),
      runReengagementTick(deps(c2, fake.client)),
    ])
    const tokens = fake.messages().map((m) => m.to)
    expect(tokens).toHaveLength(5)
    expect(new Set(tokens).size).toBe(5)
  })

  it('flags: desligado não faz nada; allowlist restringe quem entra e recebe', async () => {
    const a = await stalledUser('2026-11-20')
    const b = await stalledUser('2026-11-20')
    const fake = fakeClient()
    const c = clock('2026-11-20T23:00:00Z')
    const off = await runReengagementTick(deps(c, fake.client, { enabled: false }))
    expect(off.status).toBe('disabled')
    expect(await db`SELECT 1 FROM push_enrollments`).toHaveLength(0)

    await ticks(c, fake.client, '2026-11-20T23:00:00Z', '2026-11-21T16:00:00Z', { allowlist: [a] })
    expect((await db`SELECT user_id FROM push_enrollments`).map((r) => r.user_id)).toEqual([a])
    expect(fake.messages().map((m) => m.to)).toEqual([`ExponentPushToken[${a}]`])
    expect(b).toBeTruthy()

    // Lista com id malformado não casa com ninguém.
    const none = await runReengagementTick(deps(c, fake.client, { allowlist: ['nao-e-uuid'] }))
    expect(none.evaluated).toBe(0)
  })

  it('falha do cliente vira failed sem derrubar o lote; DeviceNotRegistered desliga o aparelho', async () => {
    const users: string[] = []
    for (let i = 0; i < 3; i++) {
      const u = await stalledUser('2026-11-20')
      users.push(u)
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
    }
    const [boom, gone, ok] = users
    const fake = fakeClient((messages) => {
      if (messages.some((m) => m.to.includes(boom))) throw new Error('Expo fora do ar')
      return messages.map((m) =>
        m.to.includes(gone)
          ? { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } }
          : { status: 'ok', id: `ticket-${m.to}` },
      )
    })
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client, {}, { batchSize: 1 }))
    const rows = new Map((await sends()).map((r) => [r.user_id, r]))
    expect(rows.get(boom)).toMatchObject({ status: 'failed', reason: 'expo_error' })
    expect(rows.get(gone)).toMatchObject({ status: 'failed', reason: 'DeviceNotRegistered' })
    expect(rows.get(ok)).toMatchObject({ status: 'sent' })
    const [dev] = await db`SELECT disabled_at FROM push_devices WHERE user_id = ${gone}`
    expect(dev.disabled_at).toBeInstanceOf(Date)
    const [sent] = await db`SELECT ticket_ids FROM push_sends WHERE user_id = ${ok}`
    expect(sent.ticket_ids).toEqual([
      { id: `ticket-ExponentPushToken[${ok}]`, token: `ExponentPushToken[${ok}]` },
    ])
  })

  it('jitter: envios espalhados em até 4 min dentro do tick, com relógio controlado', async () => {
    for (let i = 0; i < 12; i++) {
      const u = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
    }
    const start = new Date('2026-11-22T22:15:00Z').getTime()
    const at: number[] = []
    const c = clock('2026-11-22T22:15:00Z')
    const fake = fakeClient((m) => {
      at.push(c.now().getTime())
      return m.map(() => ({ status: 'ok', id: randomUUID() }))
    })
    await runReengagementTick(deps(c, fake.client))
    expect(fake.messages()).toHaveLength(12)
    expect(new Set(at).size).toBeGreaterThan(1)
    for (const t of at) {
      expect(t).toBeGreaterThanOrEqual(start)
      expect(t).toBeLessThan(start + REENGAGEMENT_RULES.jitterMaxMs)
    }
    expect(c.sleeps.reduce((a, b) => a + b, 0)).toBeLessThan(REENGAGEMENT_RULES.jitterMaxMs)
    const rows = await db`SELECT sent_at FROM push_sends WHERE status = 'sent'`
    for (const r of rows)
      expect(r.sent_at.getTime()).toBeLessThan(start + REENGAGEMENT_RULES.jitterMaxMs)
  })

  it('vários aparelhos: um push para cada token ativo; desligados ficam de fora', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    await db`INSERT INTO push_devices(user_id, expo_token, platform, last_seen_at) VALUES
      (${user}, 'ExpoPushToken[second]', 'android', '2026-01-01'),
      (${user}, 'ExpoPushToken[off]', 'android', '2026-01-01')`
    await db`UPDATE push_devices SET disabled_at = now() WHERE expo_token = 'ExpoPushToken[off]'`
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(
      fake
        .messages()
        .map((m) => m.to)
        .sort(),
    ).toEqual(['ExpoPushToken[second]', `ExponentPushToken[${user}]`].sort())
    expect(await sends()).toHaveLength(1)
  })

  it('payload segue o contrato (§7.2) e o canal Android lembretes', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const contract = pushContract<{
      android_channel_id: string
      known: { data: Record<string, unknown> }[]
    }>('notification-payloads.json')
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    const [msg] = fake.messages()
    const [row] = await db`SELECT id FROM push_sends WHERE user_id = ${user}`
    const expected = contract.known.find((k) => k.data.step === 2)?.data
    expect(msg.channelId).toBe(contract.android_channel_id)
    expect(Object.keys(msg.data).sort()).toEqual(Object.keys(expected ?? {}).sort())
    expect(msg.data).toEqual({ ...expected, send_id: row.id })
    expect(msg.title.length).toBeGreaterThan(0)
    expect(msg.body).toContain('6 dias')
  })

  it('R5 no tick: aparelho visto há 3 h → recently_open', async () => {
    const user = await stalledUser('2026-11-20', { seenAt: '2026-11-22T19:00:00Z' })
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.batches).toHaveLength(0)
    expect((await sends())[0]).toMatchObject({
      step: 2,
      status: 'skipped',
      reason: 'recently_open',
    })
  })

  it('fuso inválido gravado no aparelho não derruba o tick (vale São Paulo)', async () => {
    const user = await stalledUser('2026-11-20', { tz: 'Nada/Disso' })
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.messages().map((m) => m.data.step)).toEqual([2])
  })

  it('R3 pelo banco: push recente (outro tipo, dry_run ou reserva) bloqueia o passo devido', async () => {
    const cases = [
      ['social', null, null, 'sent', null],
      ['reengagement', '2026-11-10', 1, 'dry_run', null],
      ['reengagement', '2026-11-10', 1, 'failed', 'in_flight'],
    ] as const
    const users: string[] = []
    for (const [kind, episode, step, status, reason] of cases) {
      const u = await stalledUser('2026-11-20')
      users.push(u)
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
      await db`INSERT INTO push_sends(user_id, kind, episode_date, step, status, reason, sent_at)
        VALUES (${u}, ${kind}, ${episode}, ${step}, ${status}, ${reason}, '2026-11-22T12:15:00Z')`
    }
    const fake = fakeClient()
    const c = clock('2026-11-22T22:15:00Z')
    await runReengagementTick(deps(c, fake.client))
    expect(fake.batches).toHaveLength(0)
    for (const u of users) {
      const [row] = await db`SELECT status, reason FROM push_sends
        WHERE user_id = ${u} AND episode_date = '2026-11-20' AND step = 2`
      expect(row).toEqual({ status: 'skipped', reason: 'daily_cap' })
    }
  })

  /** Dieta ativa com refeições por dia da semana (1 = segunda … 7 = domingo). */
  async function activeDiet(
    user: string,
    days: Record<number, [string, string, string, number][]>,
    createdAt = '2026-11-01T12:00:00Z',
  ) {
    const [diet] = await db`INSERT INTO diets(user_id, name, tdee_calories, target_calories,
      target_protein_g, target_carbs_g, target_fat_g, status, created_at)
      VALUES (${user}, 'Plano', 2000, 1800, 120, 200, 60, 'active', ${createdAt}) RETURNING id`
    for (const [dayNumber, meals] of Object.entries(days)) {
      const [day] = await db`INSERT INTO diet_days(diet_id, day_number, day_name)
        VALUES (${diet.id}, ${Number(dayNumber)}, 'Dia') RETURNING id`
      let order = 0
      for (const [mealType, name, time, kcal] of meals)
        await db`INSERT INTO diet_meals(diet_day_id, meal_type, name, time_suggestion, total_calories, sort_order)
          VALUES (${day.id}, ${mealType}, ${name}, ${time}, ${kcal}, ${order++})`
    }
  }

  it('plano pelo banco: dia 1 no almoço e dia 3 no jantar do dia da semana local, da dieta ativa mais nova', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    // Dieta antiga (ainda marcada ativa) com outros horários: não vale.
    await activeDiet(
      user,
      { 6: [['lunch', 'Almoço', '13:00', 700]], 1: [['dinner', 'Janta velha', '18:00', 400]] },
      '2026-10-01T12:00:00Z',
    )
    // 21/11 é sábado (6), 23/11 é segunda (1).
    await activeDiet(user, {
      6: [['lunch', 'Almoço', '12:00', 650]],
      1: [
        ['lunch', 'Almoço', '12:00', 650],
        ['dinner', 'Jantar', '19:30', 520],
      ],
    })
    const fake = fakeClient()
    const c = clock('2026-11-21T15:15:00Z') // 12h15 SP
    await runReengagementTick(deps(c, fake.client))
    c.set('2026-11-23T22:45:00Z') // 19h45 SP
    await runReengagementTick(deps(c, fake.client))
    const msgs = fake.messages()
    expect(msgs.map((m) => m.data.step)).toEqual([1, 3])
    expect(msgs[1].data.deep_link).toBe('diet_today')
    expect(msgs[1].body).toContain('Jantar')
    expect(msgs[1].body).toContain('520')
  })

  it('plano pelo banco: sem refeições no dia da semana de hoje, o dia 3 não sai', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    await activeDiet(user, { 2: [['dinner', 'Jantar', '19:30', 520]] }) // só terça
    const fake = fakeClient()
    const c = clock('2026-11-23T03:00:00Z')
    await ticks(c, fake.client, '2026-11-23T03:00:00Z', '2026-11-24T02:45:00Z')
    expect(fake.messages()).toHaveLength(0)
  })

  it('silêncio noturno rechecado na hora do envio (depois do jitter)', async () => {
    const user = await stalledUser('2026-11-20')
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
    await activeDiet(user, { 1: [['dinner', 'Jantar', '20:45', 520]] })
    const fake = fakeClient()
    // Avaliado às 20h55 SP; quando chega a hora de enviar, já são 21h06.
    let calls = 0
    const now = () => new Date(calls++ === 0 ? '2026-11-23T23:55:00Z' : '2026-11-24T00:06:00Z')
    await runReengagementTick(deps(clock('2026-11-23T23:55:00Z'), fake.client, {}, { now }))
    expect(fake.batches).toHaveLength(0)
    expect((await sends())[0]).toMatchObject({ step: 3, status: 'skipped', reason: 'quiet_hours' })
  })

  describe('janela do tick com o jitter do agendador (Hobby: até 15 min)', () => {
    const lastEnd = async () => {
      const [r] = await db`SELECT last_window_end FROM push_tick_state`
      return (r?.last_window_end as Date | undefined)?.toISOString()
    }

    it('ticks às 12h16 e 12h44: o passo planejado para 12h20 sai exatamente uma vez', async () => {
      const user = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
      await activeDiet(user, { 6: [['lunch', 'Almoço', '12:20', 650]] }) // 21/11 = sábado
      const fake = fakeClient()
      const c = clock('2026-11-21T15:16:00Z') // 12h16 SP
      await runReengagementTick(deps(c, fake.client))
      expect(fake.messages()).toHaveLength(0)
      expect(await lastEnd()).toBe('2026-11-21T15:16:00.000Z')
      c.set('2026-11-21T15:44:00Z') // 12h44 SP: janela [12h16, 12h44)
      await runReengagementTick(deps(c, fake.client))
      c.set('2026-11-21T15:59:00Z')
      await runReengagementTick(deps(c, fake.client))
      expect(fake.messages().map((m) => m.data.step)).toEqual([1])
      expect(await sends()).toEqual([expect.objectContaining({ step: 1, status: 'sent' })])
    })

    it('primeira execução: janela [agora − 15 min, agora)', async () => {
      const user = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
      const fake = fakeClient()
      // Alvo do dia 2: 22:00Z. 22:16 → janela [22:01, 22:16): fora.
      await runReengagementTick(deps(clock('2026-11-22T22:16:00Z'), fake.client))
      expect(fake.messages()).toHaveLength(0)
      await db`TRUNCATE push_tick_state`
      await runReengagementTick(deps(clock('2026-11-22T22:14:00Z'), fake.client))
      expect(fake.messages().map((m) => m.data.step)).toEqual([2])
    })

    it('agendador parado 3 h: o tick seguinte só olha os últimos 30 min (R1)', async () => {
      const user = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
      const fake = fakeClient()
      const c = clock('2026-11-22T19:30:00Z') // 16h30 SP
      await runReengagementTick(deps(c, fake.client))
      // Volta às 19h45 SP (22:45Z): o alvo das 19h (22:00Z) ficou 45 min para trás.
      c.set('2026-11-22T22:45:00Z')
      await runReengagementTick(deps(c, fake.client))
      expect(fake.messages()).toHaveLength(0)
      expect(await sends()).toHaveLength(0)
      expect(await lastEnd()).toBe('2026-11-22T22:45:00.000Z')
    })

    it('dentro do limite de 30 min, o atraso do agendador é coberto', async () => {
      const user = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
      const fake = fakeClient()
      const c = clock('2026-11-22T21:50:00Z')
      await runReengagementTick(deps(c, fake.client))
      c.set('2026-11-22T22:19:00Z') // 29 min depois; alvo 22:00Z
      await runReengagementTick(deps(c, fake.client))
      expect(fake.messages().map((m) => m.data.step)).toEqual([2])
    })

    it('ticks concorrentes: sem duplicar e sem buraco', async () => {
      const users: string[] = []
      for (let i = 0; i < 4; i++) {
        const u = await stalledUser('2026-11-20')
        users.push(u)
        await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${u}, '2026-11-20', 0)`
      }
      const fake = fakeClient()
      await runReengagementTick(deps(clock('2026-11-22T21:50:00Z'), fake.client))
      // Dois ticks quase juntos depois do alvo (22:00Z).
      await Promise.all([
        runReengagementTick(deps(clock('2026-11-22T22:10:00Z'), fake.client)),
        runReengagementTick(deps(clock('2026-11-22T22:11:00Z'), fake.client)),
      ])
      const tokens = fake.messages().map((m) => m.to)
      expect(tokens.sort()).toEqual(users.map((u) => `ExponentPushToken[${u}]`).sort())
      expect(await lastEnd()).toBe('2026-11-22T22:11:00.000Z')
    })

    it('dry-run usa a mesma janela e não chama o Expo', async () => {
      const user = await stalledUser('2026-11-20')
      await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${user}, '2026-11-20', 0)`
      const fake = fakeClient()
      const c = clock('2026-11-22T21:56:00Z')
      await runReengagementTick(deps(c, fake.client, { dryRun: true }))
      c.set('2026-11-22T22:24:00Z')
      await runReengagementTick(deps(c, fake.client, { dryRun: true }))
      expect(fake.batches).toHaveLength(0)
      expect(await sends()).toEqual([expect.objectContaining({ step: 2, status: 'dry_run' })])
    })
  })

  describe('recibos (A5)', () => {
    async function sentWithTickets(
      user: string,
      step: number,
      sentAt: string,
      tickets: { id: string; token: string }[],
    ) {
      await db`INSERT INTO push_sends(user_id, kind, episode_date, step, status, sent_at, ticket_ids)
        VALUES (${user}, 'reengagement', '2026-11-20', ${step}, 'sent', ${sentAt}, ${db.json(tickets)})`
    }

    it('DeviceNotRegistered desliga o aparelho; outros erros são ignorados; não consulta de novo', async () => {
      const user = await stalledUser('2026-11-20')
      const token = `ExponentPushToken[${user}]`
      await db`INSERT INTO push_devices(user_id, expo_token, platform) VALUES (${user}, 'ExpoPushToken[big]', 'android')`
      await sentWithTickets(user, 1, '2026-11-22T15:45:00Z', [
        { id: 'r-gone', token },
        { id: 'r-big', token: 'ExpoPushToken[big]' },
      ])
      await sentWithTickets(user, 2, '2026-11-22T22:15:00Z', [{ id: 'r-ok', token }])
      const asked: string[][] = []
      const client: PushClient = {
        send: async () => [],
        getReceipts: async (ids) => {
          asked.push(ids)
          const all: Record<
            string,
            { status: 'ok' } | { status: 'error'; details: { error: string } }
          > = {
            'r-gone': { status: 'error', details: { error: 'DeviceNotRegistered' } },
            'r-big': { status: 'error', details: { error: 'MessageTooBig' } },
            'r-ok': { status: 'ok' },
          }
          return Object.fromEntries(ids.filter((id) => all[id]).map((id) => [id, all[id]]))
        },
      }
      const now = () => new Date('2026-11-22T23:00:00Z')
      const result = await processPushReceipts({ db, log: silent, client, now })
      expect(asked.flat().sort()).toEqual(['r-big', 'r-gone', 'r-ok'])
      expect(result).toEqual({ checked: 2, disabled: 1 })
      const devices = await db`SELECT expo_token, disabled_at FROM push_devices ORDER BY expo_token`
      expect(devices.find((d) => d.expo_token === token)?.disabled_at).toBeInstanceOf(Date)
      expect(devices.find((d) => d.expo_token === 'ExpoPushToken[big]')?.disabled_at).toBeNull()

      asked.length = 0
      await processPushReceipts({ db, log: silent, client, now })
      expect(asked).toEqual([])
    })

    it('envio com menos de 15 min ou mais de 24 h fica de fora; recibo ainda ausente fica para depois', async () => {
      const user = await stalledUser('2026-11-20')
      const token = `ExponentPushToken[${user}]`
      await sentWithTickets(user, 1, '2026-11-22T22:50:00Z', [{ id: 'r-new', token }])
      await sentWithTickets(user, 2, '2026-11-20T12:00:00Z', [{ id: 'r-old', token }])
      await sentWithTickets(user, 3, '2026-11-22T20:00:00Z', [{ id: 'r-pending', token }])
      const asked: string[] = []
      const client: PushClient = {
        send: async () => [],
        getReceipts: async (ids) => {
          asked.push(...ids)
          return {}
        },
      }
      const now = () => new Date('2026-11-22T23:00:00Z')
      expect(await processPushReceipts({ db, log: silent, client, now })).toEqual({
        checked: 0,
        disabled: 0,
      })
      expect(asked).toEqual(['r-pending'])
      const [row] = await db`SELECT receipts_checked_at FROM push_sends WHERE step = 3`
      expect(row.receipts_checked_at).toBeNull()
    })

    it('falha do Expo nos recibos não marca nada e não lança', async () => {
      const user = await stalledUser('2026-11-20')
      await sentWithTickets(user, 1, '2026-11-22T20:00:00Z', [
        { id: 'r1', token: `ExponentPushToken[${user}]` },
      ])
      const client: PushClient = {
        send: async () => [],
        getReceipts: async () => {
          throw new Error('fora do ar')
        },
      }
      const result = await processPushReceipts({
        db,
        log: silent,
        client,
        now: () => new Date('2026-11-22T23:00:00Z'),
      })
      expect(result).toEqual({ checked: 0, disabled: 0 })
      const [row] = await db`SELECT receipts_checked_at FROM push_sends`
      expect(row.receipts_checked_at).toBeNull()
    })
  })
})
