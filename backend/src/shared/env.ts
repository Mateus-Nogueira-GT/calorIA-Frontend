import 'dotenv/config'
import { z } from 'zod'

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(3000),
    HOST: z.string().default('0.0.0.0'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
    CORS_ORIGIN: z.string().default('*'),

    CREDITS_ENFORCEMENT_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    CREDIT_INVITES_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    INVITE_PUBLIC_URL: z
      .string()
      .url()
      .refine((value) => new URL(value).protocol === 'https:', 'Invite URL must use HTTPS')
      .default('https://calor-ia-frontend.vercel.app/convite'),
    REFERRALS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    REFERRAL_PUBLIC_URL: z
      .string()
      .url()
      .refine((value) => new URL(value).protocol === 'https:', 'Referral URL must use HTTPS')
      .default('https://app.caloriaoficial.com.br/convite'),

    // Assinatura paga pelo Asaas (spec 2026-11-09). Desligada até aplicar a
    // migração 026 e cadastrar os planos.
    SUBSCRIPTIONS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Recarga de créditos pelo Asaas (spec 2026-11-12). Desligada até aplicar a
    // migração 027 e cadastrar os pacotes.
    CREDIT_PURCHASES_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    ASAAS_ENV: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.enum(['sandbox', 'production']).default('sandbox'),
    ),
    ASAAS_API_KEY: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),
    // Mesmo valor cadastrado no webhook do Asaas (header asaas-access-token).
    ASAAS_WEBHOOK_TOKEN: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().min(32).max(255).optional(),
    ),
    ASAAS_SUCCESS_URL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z
        .string()
        .url()
        .refine((value) => new URL(value).protocol === 'https:', 'Use HTTPS')
        .optional(),
    ),

    // Push de reengajamento (spec 2026-11-29 §4.7). Desligado por padrão; ligado,
    // começa em dry-run (grava push_sends, não chama o Expo).
    PUSH_REENGAGEMENT_ENABLED: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    PUSH_REENGAGEMENT_DRY_RUN: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z
        .enum(['true', 'false'])
        .default('true')
        .transform((v) => v === 'true'),
    ),
    // Ids separados por vírgula. Vazio = todos. Id malformado não casa com ninguém.
    PUSH_REENGAGEMENT_ALLOWLIST: z.preprocess(
      (v) => ((typeof v === 'string' && v.trim() === '') || v == null ? undefined : v),
      z
        .string()
        .optional()
        .transform((v) =>
          v === undefined
            ? null
            : v
                .split(',')
                .map((id) => id.trim())
                .filter(Boolean),
        ),
    ),
    // R7: acima disto, o tick não envia nada (disjuntor).
    PUSH_TICK_MAX_SENDS: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.coerce.number().int().positive().default(500),
    ),
    // Minutos que o tick olha para trás, no máximo, desde o fim da última janela
    // (o jitter do Vercel Hobby atrasa o tick até 15 min). Depois de uma queda,
    // nada mais velho que isto é recuperado (R1).
    PUSH_TICK_MAX_LOOKBACK: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.coerce.number().int().positive().max(120).default(30),
    ),
    // Protege /internal/push/* (Vercel Schedules manda Authorization: Bearer).
    // Ausente → as rotas internas sempre respondem 401.
    CRON_SECRET: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),
    // Opcional: só se o "Enhanced Push Security" estiver ligado no projeto Expo.
    EXPO_ACCESS_TOKEN: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),

    // Supabase
    SUPABASE_URL: z.string().url(),
    SUPABASE_ANON_KEY: z.string(),
    SUPABASE_SERVICE_ROLE_KEY: z.string(),
    // Legado: a autenticação real valida o JWT (ES256) via JWKS do Supabase,
    // não por este segredo simétrico. Mantido opcional só por compatibilidade.
    SUPABASE_JWT_SECRET: z.string().optional(),
    DATABASE_URL: z.string(),

    // URL da tela web de redefinição de senha (link do email de recovery).
    // Vazio/ausente → o Supabase usa o Site URL configurado no projeto.
    PASSWORD_RESET_REDIRECT_URL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().url().optional(),
    ),

    // A4 do pente fino: cadastro por e-mail exige confirmar o e-mail antes da
    // sessão. Desligada (padrão) = conta já confirmada e sessão na resposta,
    // como as versões instaladas do app esperam. Não protege contas antigas.
    AUTH_REQUIRE_EMAIL_CONFIRMATION: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    // Para onde o link de confirmação leva. Vazio → Site URL do projeto. Precisa
    // estar na allow-list de Redirect URLs do Supabase.
    AUTH_EMAIL_CONFIRMATION_REDIRECT_URL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().url().optional(),
    ),
    // A5 do pente fino: /auth/reset-password só com a sessão de recuperação do
    // link do e-mail. `log` (padrão) só registra o formato do `amr` e se haveria
    // recusa; `enforce` exige amr recovery/otp de até 1 h (senão 401). Ligar
    // `enforce` só depois de ler os logs do `amr` em produção.
    AUTH_RESET_REQUIRE_RECOVERY: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.enum(['log', 'enforce']).default('log'),
    ),

    // IA via OpenRouter (API compatível com a OpenAI). OPENAI_API_KEY é a key do
    // OpenRouter; OPENAI_BASE_URL aponta para o endpoint do OpenRouter. Os modelos
    // vêm prefixados (ex: openai/gpt-6.1-sol).
    OPENAI_API_KEY: z.string(),
    // preprocess: env var em branco na Vercel vira string vazia (não undefined),
    // o que puraria o default. Tratamos '' como ausente para o default valer.
    OPENAI_BASE_URL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().url().default('https://openrouter.ai/api/v1'),
    ),
    OPENAI_MODEL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().default('openai/gpt-6.1-sol'),
    ),
    OPENAI_VISION_MODEL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().default('openai/gpt-6.1-sol'),
    ),
    OPENAI_VISION_DETAIL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.enum(['low', 'high']).default('high'),
    ),
    // Versão do prompt da visão: v3 até a aceitação do v4.
    OPENAI_VISION_PROMPT: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.enum(['v3', 'v4']).default('v3'),
    ),
    OPENAI_VISION_REASONING_EFFORT: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.enum(['low', 'medium', 'high']).default('low'),
    ),
    // Modelo de transcrição de áudio do coach (endpoint /audio/transcriptions do
    // OpenRouter). Default resolvido no service: openai/whisper-1.
    OPENAI_TRANSCRIBE_MODEL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),
    // Resposta falada do Coach (TTS via OpenRouter /audio/speech).
    OPENAI_TTS_MODEL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().default('google/gemini-3.8-flash-tts'),
    ),
    OPENAI_TTS_VOICE: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().default('Kore'),
    ),
    // 'pcm' (Gemini TTS só aceita PCM; o servidor converte para WAV) ou 'mp3'.
    OPENAI_TTS_FORMAT: z.enum(['pcm', 'mp3']).default('pcm'),
    OPENAI_TTS_PCM_RATE: z.coerce.number().int().positive().default(24000),
    COACH_SPEECH_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    // Modelo da GERAÇÃO DE DIAS da dieta. Default = OPENAI_MODEL (resolvido no
    // transform abaixo): o custo só muda com opt-in explícito. Gerar um dia de
    // cardápio estruturado não precisa do modelo topo — aponte para um médio.
    OPENAI_DIET_MODEL: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),
    // Fallbacks do OpenRouter (CSV) — resiliência contra indisponibilidade do
    // modelo primário. Vazio = comportamento atual (sem fallback).
    OPENAI_FALLBACK_MODELS: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.string().optional(),
    ),
    // OP2: teto diário de tokens por usuário (soma de ai_usage nas últimas 24h),
    // contado separado para o coach (chat/voz) e para a visão. Acima → 429.
    AI_DAILY_TOKEN_CAP: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.coerce.number().int().positive().default(200_000),
    ),
    // Teto diário de tokens da geração de dieta (diet_day), separado do coach:
    // uma dieta são 7 chamadas de até 20k tokens de saída cada. 400k ≈ 2 dietas
    // completas no pior caso (estimativa; ajustar pelo consumo real em ai_usage).
    AI_DIET_DAILY_TOKEN_CAP: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.coerce.number().int().positive().default(400_000),
    ),
    // Teto diário de tokens de visão somado entre TODOS os convidados (scanner
    // sem conta). Um scan custa ~2-5k tokens; 1M ≈ 200-500 scans/dia.
    GUEST_VISION_DAILY_TOKEN_CAP: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      z.coerce.number().int().positive().default(1_000_000),
    ),
  })
  .transform((e) => ({
    ...e,
    // Default derivado: sem OPENAI_DIET_MODEL, usa o modelo principal.
    OPENAI_DIET_MODEL: e.OPENAI_DIET_MODEL || e.OPENAI_MODEL,
  }))

export type Env = z.infer<typeof envSchema>

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const details = Object.entries(parsed.error.flatten().fieldErrors)
    .map(([field, messages]) => `   ${field}: ${messages?.join(', ')}`)
    .join('\n')
  const message = `❌  Variáveis de ambiente inválidas ou ausentes:\n${details}`
  console.error(message)
  // Em ambiente serverless (Vercel), process.exit derruba a função sem log
  // tratável. Lançamos um erro: o handler captura e responde 500 com log claro,
  // e o index.ts local falha cedo ao propagar (fail-fast em dev).
  throw new Error(message)
}

export const env = parsed.data
