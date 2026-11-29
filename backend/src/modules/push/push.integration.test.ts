import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createPushUser,
  deleteAsAuth,
  pushTestDb,
  pushTestUrl,
  reapplyMigration,
  resetPushSchema,
} from '../../shared/testing/push-schema.js'

/**
 * Migrations 034/035 e `user_last_registro` (A1 do plano do push). Opt-in, só
 * banco descartável local: PUSH_TEST_DATABASE_URL com `push_test` no nome.
 */
;(pushTestUrl ? describe : describe.skip)('push / migrations em PostgreSQL real', () => {
  const db = pushTestDb()
  const TOKEN = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]'

  beforeAll(() => resetPushSchema(db))
  afterAll(async () => {
    await db.end()
  })

  async function user() {
    const id = randomUUID()
    await createPushUser(db, id)
    return id
  }

  async function dietMeal(userId: string, completedAt: string | null) {
    const [diet] = await db`INSERT INTO diets(user_id, name, tdee_calories, target_calories,
      target_protein_g, target_carbs_g, target_fat_g) VALUES (${userId}, 'Plano', 2000, 1800, 120, 200, 60)
      RETURNING id`
    const [day] = await db`INSERT INTO diet_days(diet_id, day_number, day_name)
      VALUES (${diet.id}, 1, 'Segunda-feira') RETURNING id`
    await db`INSERT INTO diet_meals(diet_day_id, meal_type, name, time_suggestion, completed_at, is_completed)
      VALUES (${day.id}, 'lunch', 'Almoço', '12:00', ${completedAt}, ${completedAt !== null})`
  }

  it('as migrations são idempotentes', async () => {
    await reapplyMigration(db, '034_push_devices.sql')
    await reapplyMigration(db, '035_push_reengagement.sql')
  })

  it('perfil ganha meta de peso e preferências com padrões seguros', async () => {
    const id = await user()
    const [p] = await db`SELECT target_weight_kg, push_reminders_enabled, push_show_numbers
      FROM profiles WHERE id = ${id}`
    expect(p).toEqual({
      target_weight_kg: null,
      push_reminders_enabled: true,
      push_show_numbers: false,
    })
    await db`UPDATE profiles SET target_weight_kg = 68.5 WHERE id = ${id}`
    for (const bad of [19.9, 400.1])
      await expect(
        db`UPDATE profiles SET target_weight_kg = ${bad} WHERE id = ${id}`,
      ).rejects.toMatchObject({ code: '23514' })
  })

  it('push_devices: token único, formato, plataforma e fuso checados', async () => {
    const id = await user()
    const insert = (token: string, platform = 'ios', who = id) =>
      db`INSERT INTO push_devices(user_id, expo_token, platform, timezone, app_version)
        VALUES (${who}, ${token}, ${platform}, 'America/Sao_Paulo', '1.0.2')`
    await insert(TOKEN)
    await expect(insert(TOKEN, 'ios', await user())).rejects.toMatchObject({ code: '23505' })
    await expect(insert('abc')).rejects.toMatchObject({ code: '23514' })
    await expect(insert('ExpoPushToken[yyy]', 'windows')).rejects.toMatchObject({
      code: '23514',
    })
    await insert('ExpoPushToken[yyy]', 'android')
    const [row] = await db`SELECT last_seen_at, created_at, disabled_at, timezone
      FROM push_devices WHERE expo_token = ${TOKEN}`
    expect(row.last_seen_at).toBeInstanceOf(Date)
    expect(row.disabled_at).toBeNull()
  })

  it('push_enrollments: um ponto de entrada por usuário e episódio', async () => {
    const id = await user()
    const enroll = (day: number) =>
      db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day)
        VALUES (${id}, '2026-11-20', ${day})`
    await enroll(3)
    await expect(enroll(4)).rejects.toMatchObject({ code: '23505' })
    await expect(
      db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${id}, '2026-11-21', -1)`,
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('push_sends: um passo por episódio; status, passo e motivo checados', async () => {
    const id = await user()
    const send = (
      step: number,
      status = 'sent',
      reason: string | null = null,
      episode = '2026-11-20',
    ) =>
      db`INSERT INTO push_sends(user_id, kind, episode_date, step, status, reason)
        VALUES (${id}, 'reengagement', ${episode}, ${step}, ${status}, ${reason})`
    await send(1)
    await expect(send(1, 'dry_run')).rejects.toMatchObject({ code: '23505' })
    await send(1, 'sent', null, '2026-11-25')
    await expect(send(4)).rejects.toMatchObject({ code: '23514' })
    await expect(send(2, 'queued')).rejects.toMatchObject({ code: '23514' })
    // skipped sempre diz por quê.
    await expect(send(2, 'skipped')).rejects.toMatchObject({ code: '23514' })
    await send(2, 'skipped', 'daily_cap')
    // Reengajamento exige episódio e passo.
    await expect(
      db`INSERT INTO push_sends(user_id, kind, status) VALUES (${id}, 'reengagement', 'sent')`,
    ).rejects.toMatchObject({ code: '23514' })
    const [row] =
      await db`SELECT ticket_ids, opened_at FROM push_sends WHERE user_id = ${id} LIMIT 1`
    expect(row).toEqual({ ticket_ids: [], opened_at: null })
  })

  it('push_tick_state: uma linha só (id = 1), RLS ligada, sem acesso do cliente', async () => {
    await db`INSERT INTO push_tick_state(last_window_end) VALUES ('2026-11-22T12:00:00Z')`
    await expect(
      db`INSERT INTO push_tick_state(id, last_window_end) VALUES (2, now())`,
    ).rejects.toMatchObject({ code: '23514' })
    await expect(
      db`INSERT INTO push_tick_state(last_window_end) VALUES (now())`,
    ).rejects.toMatchObject({
      code: '23505',
    })
    const [t] = await db`SELECT relrowsecurity FROM pg_class WHERE relname = 'push_tick_state'`
    expect(t.relrowsecurity).toBe(true)
    const grants = await db`SELECT 1 FROM information_schema.role_table_grants
      WHERE grantee IN ('anon', 'authenticated', 'PUBLIC') AND table_name = 'push_tick_state'`
    expect(grants).toHaveLength(0)
    await db`DELETE FROM push_tick_state`
  })

  it('tabelas novas: RLS ligada e nenhum acesso para anon/authenticated', async () => {
    const rls = await db`SELECT relname, relrowsecurity FROM pg_class
      WHERE relname IN ('push_devices', 'push_enrollments', 'push_sends') ORDER BY relname`
    expect(rls).toEqual([
      { relname: 'push_devices', relrowsecurity: true },
      { relname: 'push_enrollments', relrowsecurity: true },
      { relname: 'push_sends', relrowsecurity: true },
    ])
    const grants = await db`SELECT table_name FROM information_schema.role_table_grants
      WHERE grantee IN ('anon', 'authenticated', 'PUBLIC')
        AND table_name IN ('push_devices', 'push_enrollments', 'push_sends')`
    expect(grants).toHaveLength(0)
    const policies = await db`SELECT 1 FROM pg_policies
      WHERE tablename IN ('push_devices', 'push_enrollments', 'push_sends')`
    expect(policies).toHaveLength(0)
    const [fn] = await db`SELECT
      has_function_privilege('anon', 'public.user_last_registro(uuid, text)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'public.user_last_registro(uuid, text)', 'EXECUTE') AS auth`
    expect(fn).toEqual({ anon: false, auth: false })
  })

  it('exclusão da conta (papel do Auth) apaga aparelhos, entradas e envios', async () => {
    const id = await user()
    await db`INSERT INTO push_devices(user_id, expo_token, platform, timezone)
      VALUES (${id}, 'ExponentPushToken[del]', 'android', 'America/Manaus')`
    await db`INSERT INTO push_enrollments(user_id, episode_date, enrolled_day) VALUES (${id}, '2026-11-01', 0)`
    await db`INSERT INTO push_sends(user_id, kind, episode_date, step, status)
      VALUES (${id}, 'reengagement', '2026-11-01', 1, 'sent')`
    await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES (${id}, 'lunch', '2026-11-01')`
    await db`INSERT INTO weight_entries(user_id, date, weight_kg) VALUES (${id}, '2026-11-01', 70)`
    await dietMeal(id, '2026-11-01T15:00:00Z')

    await deleteAsAuth(db, id)

    for (const table of ['push_devices', 'push_enrollments', 'push_sends'])
      expect(await db`SELECT 1 FROM ${db(table)} WHERE user_id = ${id}`).toHaveLength(0)
    expect(await db`SELECT 1 FROM auth.users WHERE id = ${id}`).toHaveLength(0)
  })

  describe('user_last_registro', () => {
    const last = async (id: string, tz: string) => {
      const [r] = await db`SELECT user_last_registro(${id}, ${tz})::text AS d`
      return r.d as string | null
    }

    it('sem registro nenhum → null', async () => {
      expect(await last(await user(), 'America/Sao_Paulo')).toBeNull()
    })

    it('usa meal_date das refeições do diário', async () => {
      const id = await user()
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES
        (${id}, 'lunch', '2026-11-10'), (${id}, 'dinner', '2026-11-12')`
      expect(await last(id, 'America/Sao_Paulo')).toBe('2026-11-12')
    })

    it('usa a data local de diet_meals.completed_at, conforme o fuso', async () => {
      const id = await user()
      // 02:30 UTC do dia 15 = 23:30 do dia 14 em São Paulo, 22:30 em Manaus, 02:30 em Lisboa.
      await dietMeal(id, '2026-11-15T02:30:00Z')
      await dietMeal(id, null)
      expect(await last(id, 'America/Sao_Paulo')).toBe('2026-11-14')
      expect(await last(id, 'America/Manaus')).toBe('2026-11-14')
      expect(await last(id, 'Europe/Lisbon')).toBe('2026-11-15')
    })

    it('usa a data local de weight_entries.created_at (não a coluna date)', async () => {
      const id = await user()
      await db`INSERT INTO weight_entries(user_id, date, weight_kg, created_at)
        VALUES (${id}, '2026-11-01', 70, '2026-11-18T01:00:00Z')`
      expect(await last(id, 'America/Sao_Paulo')).toBe('2026-11-17')
      expect(await last(id, 'Europe/Lisbon')).toBe('2026-11-18')
    })

    it('é a maior data entre as três fontes', async () => {
      const id = await user()
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES (${id}, 'lunch', '2026-11-10')`
      await dietMeal(id, '2026-11-12T15:00:00Z')
      await db`INSERT INTO weight_entries(user_id, date, weight_kg, created_at)
        VALUES (${id}, '2026-11-11', 70, '2026-11-11T15:00:00Z')`
      expect(await last(id, 'America/Sao_Paulo')).toBe('2026-11-12')
    })

    it('user_registro_days conta dias distintos com registro nos 7 dias até a data', async () => {
      const id = await user()
      await db`INSERT INTO meals(user_id, meal_type, meal_date) VALUES
        (${id}, 'lunch', '2026-11-04'), (${id}, 'lunch', '2026-11-05'), (${id}, 'dinner', '2026-11-05'),
        (${id}, 'lunch', '2026-11-10')`
      await dietMeal(id, '2026-11-08T15:00:00Z')
      await db`INSERT INTO weight_entries(user_id, date, weight_kg, created_at)
        VALUES (${id}, '2026-11-07', 70, '2026-11-07T15:00:00Z')`
      const [r] = await db`SELECT user_registro_days(${id}, 'America/Sao_Paulo', '2026-11-10') AS n`
      // Janela de 7 dias contando a data: 04..10 → 04, 05, 07, 08 e 10.
      expect(r.n).toBe(5)
      const [r2] =
        await db`SELECT user_registro_days(${id}, 'America/Sao_Paulo', '2026-11-11') AS n`
      expect(r2.n).toBe(4)
    })
  })
})
