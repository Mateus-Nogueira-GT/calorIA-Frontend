import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

/**
 * Harness de integração do push (spec 2026-11-29): só banco descartável local.
 * Opt-in por PUSH_TEST_DATABASE_URL (nome do banco com `push_test`). Cada
 * arquivo recria os schemas: rode os arquivos em série
 * (`vitest run --no-file-parallelism ...`). Não importa vitest.
 */
export const pushTestUrl = process.env.PUSH_TEST_DATABASE_URL

if (
  pushTestUrl &&
  (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(pushTestUrl).hostname) ||
    !new URL(pushTestUrl).pathname.includes('push_test'))
)
  throw new Error('Disposable localhost push_test database required')

/**
 * Migrations reais de que o push depende (a 003 precisa da 002, a 006 da 005,
 * `streaks` está na 004, o goal `health` na 008 e a 033 altera funções da
 * 007/029), mais as novas.
 */
export const PUSH_MIGRATIONS = [
  '001_profiles.sql',
  '002_foods.sql',
  '003_meals.sql',
  '004_challenges.sql',
  '005_chat_history.sql',
  '006_diets.sql',
  '007_social.sql',
  '008_onboarding_profile.sql',
  '011_weight.sql',
  '022_meal_fiber.sql',
  '029_feed_counters_atomic.sql',
  '033_trigger_functions_security_definer.sql',
  '034_push_devices.sql',
  '035_push_reengagement.sql',
]

/** Cliente em UTC, como o Supabase (o initdb local herda o fuso da máquina). */
export function pushTestDb(max = 4): postgres.Sql {
  return postgres(pushTestUrl ?? 'postgres://localhost/unused', {
    max,
    onnotice: () => {},
    connection: { TimeZone: 'UTC' },
  })
}

async function migration(name: string) {
  return readFile(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8')
}

/** Recria public/auth com os papéis do Supabase e aplica as migrations reais. */
export async function resetPushSchema(db: postgres.Sql) {
  const [name] = await db`SELECT current_database() AS name`
  if (!String(name.name).includes('push_test'))
    throw new Error('Database name must contain push_test; harness recreates schemas')
  await db.unsafe(`DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE;
    CREATE SCHEMA public; CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA public TO PUBLIC;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
        CREATE ROLE supabase_auth_admin NOINHERIT;
      END IF;
    END $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';`)
  for (const file of PUSH_MIGRATIONS) {
    // Colunas de perfil de migrations que dependem do Storage (012) ou criam
    // tabelas alheias (015): só as colunas, antes das novas.
    if (file === '034_push_devices.sql')
      await db.unsafe(`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS avatar_emoji text;
        ALTER TABLE profiles ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;`)
    await db.unsafe(await migration(file))
  }
  // Como no Supabase: auth.users pertence ao papel do Auth, sem grants em public.
  await db.unsafe(`ALTER TABLE auth.users OWNER TO supabase_auth_admin;
    GRANT USAGE ON SCHEMA auth TO supabase_auth_admin;`)
}

/** Reaplica uma migration (teste de idempotência). */
export async function reapplyMigration(db: postgres.Sql, file: string) {
  await db.unsafe(await migration(file))
}

/** Usuário: auth.users (o trigger da 001 cria o perfil e o da 004 a linha de streaks). */
export async function createPushUser(db: postgres.Sql, id: string, fullName = 'Ana') {
  await db`INSERT INTO auth.users(id, email, raw_user_meta_data)
    VALUES (${id}, ${`${id}@x.test`}, ${db.json({ name: fullName })})`
}

/** DELETE de auth.users com o papel do Supabase Auth, como o admin.deleteUser. */
export async function deleteAsAuth(db: postgres.Sql, id: string) {
  await db.begin(async (tx) => {
    await tx.unsafe('SET LOCAL ROLE supabase_auth_admin')
    await tx`DELETE FROM auth.users WHERE id = ${id}`
  })
}
