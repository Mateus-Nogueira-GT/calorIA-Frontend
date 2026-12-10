import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { env } from '../../shared/env.js'
import { createInvite, redeemInvite } from '../credit-invites/credit-invites.service.js'
import { referralMonthKey } from './referral-policy.js'
import { checkReferralCode, getOrCreateReferralCode, redeemReferral } from './referrals.service.js'

const url = process.env.TEST_DATABASE_URL
if (url && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
  throw new Error('Disposable localhost database required')

const MIGRATIONS = [
  '20261016012212_credits_and_invites.sql',
  '20261021204335_credits_deletion_key_fix.sql',
  '20261023120000_credit_grants_unlimited.sql',
  '026_subscriptions.sql',
  '027_credit_purchases.sql',
  '028_credit_purchases_inflight_index.sql',
  '038_referrals.sql',
]

/** Recria os schemas do banco descartável e aplica as migrações de crédito até a 038. */
async function resetReferralSchema(db: postgres.Sql) {
  const [name] = await db`SELECT current_database() AS name`
  if (!String(name.name).includes('credits_test'))
    throw new Error('Database name must contain credits_test; harness recreates schemas')
  await db.unsafe(`DROP SCHEMA IF EXISTS credit_private CASCADE; DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE; CREATE SCHEMA public; CREATE SCHEMA auth;
 DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF; IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF; END $$;
 CREATE TABLE auth.users(id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE profiles(id uuid PRIMARY KEY,is_admin boolean DEFAULT false,full_name text,height_cm numeric,weight_kg numeric,goal text);
 GRANT USAGE ON SCHEMA public TO anon,authenticated; GRANT ALL ON profiles TO anon,authenticated;`)
  for (const migration of MIGRATIONS)
    await db.unsafe(
      await readFile(new URL(`../../../supabase/migrations/${migration}`, import.meta.url), 'utf8'),
    )
}
;(url ? describe : describe.skip)('cupom de indicação / PostgreSQL real', () => {
  const db = postgres(url ?? 'postgres://localhost/unused', { max: 10, onnotice: () => {} })
  const f = { db, log: { error: () => {}, warn: () => {} } } as unknown as FastifyInstance
  const old = [env.REFERRALS_ENABLED, env.CREDIT_INVITES_ENABLED] as const

  beforeAll(async () => {
    await resetReferralSchema(db)
    env.REFERRALS_ENABLED = true
    env.CREDIT_INVITES_ENABLED = true
  })
  beforeEach(async () => {
    env.REFERRALS_ENABLED = true
    await db`TRUNCATE credit_ledger,credit_welcome_claims,referrals,referral_codes,credit_invites,credit_operations,credit_wallets,profiles,auth.users CASCADE`
  })
  afterAll(async () => {
    ;[env.REFERRALS_ENABLED, env.CREDIT_INVITES_ENABLED] = old
    await db.end()
  })

  /** Conta com perfil completo criada agora, salvo indicação em contrário. */
  async function newUser(opts: { daysOld?: number; goal?: string | null } = {}) {
    const id = randomUUID()
    await db`INSERT INTO auth.users(id,created_at) VALUES(${id}, now() - make_interval(days => ${opts.daysOld ?? 0}))`
    const goal = opts.goal === undefined ? 'lose' : opts.goal
    await db`INSERT INTO profiles(id,full_name,height_cm,weight_kg,goal) VALUES(${id},'Ana Paula',165,62,${goal})`
    return id
  }
  async function newReferrer() {
    const id = await newUser({ daysOld: 90 })
    const { code } = await getOrCreateReferralCode(f, id)
    return { id, code }
  }
  const balance = async (id: string) =>
    Number(
      (await db`SELECT balance_units FROM credit_wallets WHERE user_id=${id}`)[0]?.balance_units ??
        0,
    )
  const kinds = async (id: string) =>
    (await db`SELECT kind FROM credit_ledger WHERE user_id=${id} ORDER BY created_at,kind`).map(
      (r) => r.kind,
    )

  it('getOrCreateReferralCode cria um código fixo por usuário', async () => {
    const id = await newUser()
    const a = await getOrCreateReferralCode(f, id)
    expect(a.code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/)
    expect(a.disabled).toBe(false)
    expect(await getOrCreateReferralCode(f, id)).toEqual(a)
    const both = await Promise.all([1, 2, 3].map(() => getOrCreateReferralCode(f, id)))
    expect(new Set(both.map((b) => b.code))).toEqual(new Set([a.code]))
  })

  it('getOrCreateReferralCode tenta de novo quando o código colide, até 5 vezes', async () => {
    const taken = await newReferrer()
    const id = await newUser()
    const seq = [taken.code, taken.code, 'K7MX3P']
    const got = await getOrCreateReferralCode(f, id, () => seq.shift() as string)
    expect(got.code).toBe('K7MX3P')
    const other = await newUser()
    let calls = 0
    await expect(
      getOrCreateReferralCode(f, other, () => {
        calls++
        return taken.code
      }),
    ).rejects.toThrow()
    expect(calls).toBe(5)
    expect(await db`SELECT 1 FROM referral_codes WHERE user_id=${other}`).toHaveLength(0)
  })

  it('getOrCreateReferralCode informa cupom desativado', async () => {
    const r = await newReferrer()
    await db`UPDATE referral_codes SET disabled_at=now() WHERE user_id=${r.id}`
    expect(await getOrCreateReferralCode(f, r.id)).toEqual({ code: r.code, disabled: true })
  })

  it('código inexistente, malformado e desativado → 410 REFERRAL_CODE_UNAVAILABLE', async () => {
    const r = await newReferrer()
    const user = await newUser()
    const unavailable = {
      statusCode: 410,
      code: 'REFERRAL_CODE_UNAVAILABLE',
      message: 'Cupom inválido ou desativado.',
    }
    const unknown = r.code === 'K7MX3P' ? 'K7MX3Q' : 'K7MX3P'
    for (const raw of [unknown, 'ABC', 'K7MX30', ''])
      for (const fn of [redeemReferral, checkReferralCode])
        await expect(fn(f, user, raw)).rejects.toMatchObject(unavailable)
    await db`UPDATE referral_codes SET disabled_at=now() WHERE user_id=${r.id}`
    for (const fn of [redeemReferral, checkReferralCode])
      await expect(fn(f, user, r.code)).rejects.toMatchObject(unavailable)
    expect(await balance(user)).toBe(0)
    expect(await db`SELECT 1 FROM referrals`).toHaveLength(0)
  })

  it('o próprio código → 422 REFERRAL_SELF', async () => {
    const id = await newUser()
    const { code } = await getOrCreateReferralCode(f, id)
    for (const fn of [redeemReferral, checkReferralCode])
      await expect(fn(f, id, code)).rejects.toMatchObject({
        statusCode: 422,
        code: 'REFERRAL_SELF',
        message: 'Este cupom é seu: ele serve para indicar outras pessoas.',
      })
  })

  it('conta com 8 dias → 409 REFERRAL_ACCOUNT_NOT_NEW; com 6 dias passa', async () => {
    const r = await newReferrer()
    const oldUser = await newUser({ daysOld: 8 })
    for (const fn of [redeemReferral, checkReferralCode])
      await expect(fn(f, oldUser, r.code)).rejects.toMatchObject({
        statusCode: 409,
        code: 'REFERRAL_ACCOUNT_NOT_NEW',
        message: 'O cupom vale só para contas novas.',
      })
    const recent = await newUser({ daysOld: 6 })
    expect((await redeemReferral(f, recent, r.code)).granted).toBe(true)
  })

  it('conta que já resgatou convite de admin → 409 WELCOME_ALREADY_CLAIMED', async () => {
    const admin = await newUser({ daysOld: 90 })
    const r = await newReferrer()
    const user = await newUser()
    const invite = await createInvite(f, admin, randomUUID())
    expect((await redeemInvite(f, user, String(invite.url).split('#')[1])).granted).toBe(true)
    for (const fn of [redeemReferral, checkReferralCode])
      await expect(fn(f, user, r.code)).rejects.toMatchObject({
        statusCode: 409,
        code: 'WELCOME_ALREADY_CLAIMED',
        message: 'Você já recebeu um bônus de boas-vindas.',
      })
    expect(await balance(user)).toBe(150)
    expect(await balance(r.id)).toBe(0)
  })

  it('depois do cupom, redeemInvite devolve 409 WELCOME_ALREADY_CLAIMED', async () => {
    const admin = await newUser({ daysOld: 90 })
    const r = await newReferrer()
    const user = await newUser()
    expect((await redeemReferral(f, user, r.code)).granted).toBe(true)
    const invite = await createInvite(f, admin, randomUUID())
    await expect(redeemInvite(f, user, String(invite.url).split('#')[1])).rejects.toMatchObject({
      statusCode: 409,
      code: 'WELCOME_ALREADY_CLAIMED',
    })
    expect(await balance(user)).toBe(150)
  })

  it('cupom de outro código depois de um resgate → 409 WELCOME_ALREADY_CLAIMED', async () => {
    const a = await newReferrer()
    const b = await newReferrer()
    const user = await newUser()
    await redeemReferral(f, user, a.code)
    await expect(redeemReferral(f, user, b.code)).rejects.toMatchObject({
      statusCode: 409,
      code: 'WELCOME_ALREADY_CLAIMED',
    })
    expect(await balance(b.id)).toBe(0)
  })

  it('perfil sem goal → 409 REFERRAL_PROFILE_INCOMPLETE no resgate, mas checkReferralCode passa', async () => {
    const r = await newReferrer()
    const user = await newUser({ goal: null })
    await expect(redeemReferral(f, user, r.code)).rejects.toMatchObject({
      statusCode: 409,
      code: 'REFERRAL_PROFILE_INCOMPLETE',
      message: 'Termine o cadastro para usar o cupom.',
    })
    expect(await checkReferralCode(f, user, r.code)).toEqual({ valid: true, code: r.code })
    const noProfile = randomUUID()
    await db`INSERT INTO auth.users(id) VALUES(${noProfile})`
    await expect(redeemReferral(f, noProfile, r.code)).rejects.toMatchObject({
      code: 'REFERRAL_PROFILE_INCOMPLETE',
    })
    expect(await db`SELECT 1 FROM referrals`).toHaveLength(0)
  })

  it('resgate válido: +75 para cada lado, extrato e month_key de São Paulo', async () => {
    const r = await newReferrer()
    const user = await newUser()
    const result = await redeemReferral(f, user, r.code)
    expect(result).toEqual({
      granted: true,
      grant_units: 75,
      referrer_rewarded: true,
      balance_units: 150,
      available_units: 150,
    })
    expect(await balance(user)).toBe(150)
    expect(await balance(r.id)).toBe(150)
    expect(await kinds(user)).toEqual(['welcome', 'referral_bonus'].sort())
    expect(await kinds(r.id)).toEqual(['referral_reward', 'welcome'].sort())
    const [ref] = await db`SELECT * FROM referrals`
    expect(ref).toMatchObject({
      referrer_id: r.id,
      referred_id: user,
      code: r.code,
      month_key: referralMonthKey(new Date()),
      referrer_rewarded: true,
    })
    const ledger =
      await db`SELECT user_id,actor_id,units,payment_ref FROM credit_ledger WHERE referral_id=${ref.id} ORDER BY kind`
    expect(ledger).toEqual([
      { user_id: user, actor_id: user, units: 75, payment_ref: null },
      { user_id: r.id, actor_id: user, units: 75, payment_ref: null },
    ])
    const [claim] =
      await db`SELECT invite_id,referral_id FROM credit_welcome_claims WHERE user_id=${user}`
    expect(claim).toEqual({ invite_id: null, referral_id: ref.id })
  })

  it('repetir o mesmo resgate → granted:false e saldos iguais', async () => {
    const r = await newReferrer()
    const user = await newUser()
    await redeemReferral(f, user, r.code)
    const again = await redeemReferral(f, user, r.code)
    expect(again).toMatchObject({ granted: false, grant_units: 75, balance_units: 150 })
    expect(await checkReferralCode(f, user, r.code)).toEqual({ valid: true, code: r.code })
    expect(await balance(r.id)).toBe(150)
    expect(await db`SELECT 1 FROM referrals`).toHaveLength(1)
  })

  it('dois resgates iguais em Promise.all → um concede, o outro devolve granted:false', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await newReferrer()
      const user = await newUser()
      const results = await Promise.all([
        redeemReferral(f, user, r.code),
        redeemReferral(f, user, r.code),
      ])
      expect(results.map((x) => x.granted).sort()).toEqual([false, true])
      expect(results.every((x) => x.balance_units === 150)).toBe(true)
      expect(await balance(user)).toBe(150)
      expect(await balance(r.id)).toBe(150)
    }
    expect(await db`SELECT 1 FROM referrals`).toHaveLength(5)
  })

  const seedRewarded = async (referrerId: string, code: string, n: number) => {
    const month = referralMonthKey(new Date())
    for (let i = 0; i < n; i++)
      await db`INSERT INTO referrals(referrer_id,referred_id,code,month_key,referrer_rewarded) VALUES(${referrerId},NULL,${code},${month},true)`
  }

  it('com 20 recompensas no mês, a 21ª grava referrer_rewarded=false e só o indicado ganha', async () => {
    const r = await newReferrer()
    await seedRewarded(r.id, r.code, 20)
    // Recompensas de outro mês e não recompensadas não contam.
    await db`INSERT INTO referrals(referrer_id,code,month_key,referrer_rewarded) VALUES(${r.id},${r.code},'2020-01',true),(${r.id},${r.code},${referralMonthKey(new Date())},false)`
    const user = await newUser()
    const result = await redeemReferral(f, user, r.code)
    expect(result).toMatchObject({ granted: true, referrer_rewarded: false, balance_units: 150 })
    // Só as boas-vindas automáticas da carteira criada agora; nenhuma recompensa.
    expect(await balance(r.id)).toBe(75)
    const [ref] = await db`SELECT * FROM referrals WHERE referred_id=${user}`
    expect(ref.referrer_rewarded).toBe(false)
    expect(
      await db`SELECT kind FROM credit_ledger WHERE referral_id=${ref.id}`.then((x) =>
        x.map((y) => y.kind),
      ),
    ).toEqual(['referral_bonus'])
  })

  it('19 recompensas + dois resgates em Promise.all → total 20', async () => {
    for (let round = 0; round < 6; round++) {
      const r = await newReferrer()
      await seedRewarded(r.id, r.code, 19)
      const [u1, u2] = [await newUser(), await newUser()]
      // Carteiras já existentes: o INSERT da carteira nova não pode ser o que serializa.
      for (const id of [r.id, u1, u2])
        await db`INSERT INTO credit_wallets(user_id,balance_units) VALUES(${id},75)`
      const results = await Promise.all([
        redeemReferral(f, u1, r.code),
        redeemReferral(f, u2, r.code),
      ])
      expect(results.every((x) => x.granted && x.balance_units === 150)).toBe(true)
      expect(results.map((x) => x.referrer_rewarded).sort()).toEqual([false, true])
      const [{ n }] =
        await db`SELECT count(*)::int AS n FROM referrals WHERE referrer_id=${r.id} AND referrer_rewarded`
      expect(n).toBe(20)
      const [{ rewards }] =
        await db`SELECT count(*)::int AS rewards FROM credit_ledger WHERE user_id=${r.id} AND kind='referral_reward'`
      expect(rewards).toBe(1)
      expect(await balance(r.id)).toBe(150)
    }
  })

  it("código ' k7m-x3p ' resgata o cupom K7MX3P", async () => {
    const referrer = await newUser({ daysOld: 90 })
    await db`INSERT INTO referral_codes(user_id,code) VALUES(${referrer},'K7MX3P')`
    const user = await newUser()
    expect(await checkReferralCode(f, user, ' k7m-x3p ')).toEqual({ valid: true, code: 'K7MX3P' })
    expect((await redeemReferral(f, user, ' k7m-x3p ')).granted).toBe(true)
    expect(await balance(referrer)).toBe(150)
  })

  it('quem indicou apagou a conta → 410', async () => {
    const r = await newReferrer()
    await db`DELETE FROM auth.users WHERE id=${r.id}`
    const user = await newUser()
    for (const fn of [redeemReferral, checkReferralCode])
      await expect(fn(f, user, r.code)).rejects.toMatchObject({
        statusCode: 410,
        code: 'REFERRAL_CODE_UNAVAILABLE',
      })
  })

  it('dois amigos novos trocando cupons ao mesmo tempo não travam (sem deadlock)', async () => {
    for (let i = 0; i < 8; i++) {
      const a = await newUser()
      const b = await newUser()
      const [ca, cb] = [await getOrCreateReferralCode(f, a), await getOrCreateReferralCode(f, b)]
      const results = await Promise.all([
        redeemReferral(f, a, cb.code),
        redeemReferral(f, b, ca.code),
      ])
      expect(results.every((x) => x.granted)).toBe(true)
      // 75 de boas-vindas + 75 de bônus + 75 de recompensa para cada um.
      expect(await balance(a)).toBe(225)
      expect(await balance(b)).toBe(225)
    }
  })

  it('REFERRALS_ENABLED=false → 404 nas três funções', async () => {
    const r = await newReferrer()
    const user = await newUser()
    env.REFERRALS_ENABLED = false
    const notFound = { statusCode: 404, code: 'NOT_FOUND' }
    await expect(getOrCreateReferralCode(f, user)).rejects.toMatchObject(notFound)
    await expect(checkReferralCode(f, user, r.code)).rejects.toMatchObject(notFound)
    await expect(redeemReferral(f, user, r.code)).rejects.toMatchObject(notFound)
    expect(await db`SELECT 1 FROM referral_codes WHERE user_id=${user}`).toHaveLength(0)
  })
  it('GET /referrals/me: contagens, créditos e lista contra o banco real', async () => {
    const Fastify = (await import('fastify')).default
    const { default: fastifyJwt } = await import('@fastify/jwt')
    const { default: routes } = await import('./referrals.routes.js')
    const r = await newReferrer()
    const rewarded = await newUser()
    const capped = await newUser()
    await redeemReferral(f, rewarded, r.code)
    await redeemReferral(f, capped, r.code)
    await db`UPDATE referrals SET referrer_rewarded=false WHERE referred_id=${capped}`
    await db`UPDATE referrals SET created_at=now()-interval '1 day' WHERE referred_id=${capped}`
    await db`UPDATE profiles SET full_name=NULL WHERE id=${capped}`
    const other = await newReferrer()
    await redeemReferral(f, await newUser(), other.code)
    const { serializerCompiler, validatorCompiler } = await import('fastify-type-provider-zod')
    const app = Fastify()
    app.setValidatorCompiler(validatorCompiler)
    app.setSerializerCompiler(serializerCompiler)
    await app.register(fastifyJwt, { secret: 'test-secret' })
    app.decorate('db', db)
    await app.register(routes, { prefix: '/referrals' })
    const res = await app.inject({
      method: 'GET',
      url: '/referrals/me',
      headers: { authorization: `Bearer ${app.jwt.sign({ sub: r.id })}` },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toMatchObject({
      code: r.code,
      monthlyCap: 20,
      rewardedThisMonth: 1,
      totals: { joined: 2, rewarded: 1, earnedCredits: 15 },
    })
    expect(
      body.referrals.map((x: { firstName: string | null; rewarded: boolean }) => [
        x.firstName,
        x.rewarded,
      ]),
    ).toEqual([
      ['Ana', true],
      [null, false],
    ])
    await app.close()
  })
})
