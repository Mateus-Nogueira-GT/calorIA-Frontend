/**
 * Datas e horas locais num fuso IANA, sem dependências (Intl). Datas locais
 * são 'YYYY-MM-DD'; horas, minutos desde a meia-noite.
 */

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(tz, f)
  }
  return f
}

export interface LocalParts {
  date: string
  /** Minutos desde a meia-noite local. */
  minutes: number
}

export function localParts(instant: Date, tz: string): LocalParts {
  const parts: Record<string, string> = {}
  for (const p of formatter(tz).formatToParts(instant)) parts[p.type] = p.value
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  }
}

/** Deslocamento do fuso (ms) no instante: local = UTC + offset. */
function offsetMs(instant: Date, tz: string): number {
  const parts: Record<string, string> = {}
  for (const p of formatter(tz).formatToParts(instant)) parts[p.type] = p.value
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  )
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/** Instante UTC de `date` às `minutes` no fuso (horário de verão incluído). */
export function zonedToUtc(date: string, minutes: number, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60)
  let guess = wall - offsetMs(new Date(wall), tz)
  // Segunda passada: o offset pode mudar entre o palpite e o instante real.
  guess = wall - offsetMs(new Date(guess), tz)
  return new Date(guess)
}

export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** 0 = domingo … 6 = sábado. */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

/** "19:30", "7:05", "12h", "12h30" → minutos; senão null. */
export function parseClock(value: string | null | undefined): number | null {
  if (!value) return null
  const m = /^\s*(\d{1,2})\s*[:hH]\s*(\d{2})?/.exec(value)
  if (!m) return null
  const h = Number(m[1])
  const min = m[2] ? Number(m[2]) : 0
  if (h > 23 || min > 59) return null
  return h * 60 + min
}
