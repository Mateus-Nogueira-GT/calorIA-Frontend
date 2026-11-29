import { readFileSync } from 'node:fs'

/**
 * Fixtures congelados do contrato entre as frentes (spec 2026-11-29 §7):
 * `docs/superpowers/specs/fixtures/push-contract/*.json`. Somente leitura.
 */
export function pushContract<T = unknown>(name: string): T {
  const url = new URL(
    `../../../../docs/superpowers/specs/fixtures/push-contract/${name}`,
    import.meta.url,
  )
  return JSON.parse(readFileSync(url, 'utf8')) as T
}
