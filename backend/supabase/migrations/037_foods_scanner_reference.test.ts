import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Lê o SQL da migração 037 e extrai as tuplas do INSERT para conferir os dados.
const sql = readFileSync(new URL('./037_foods_scanner_reference.sql', import.meta.url), 'utf8')

type Value = string | number | null

function parseTuple(text: string): Value[] {
  const values: Value[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === ',') {
      i++
    } else if (ch === "'") {
      let out = ''
      i++
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          out += "'"
          i += 2
        } else if (text[i] === "'") {
          i++
          break
        } else {
          out += text[i]
          i++
        }
      }
      values.push(out)
    } else {
      let end = text.indexOf(',', i)
      if (end === -1) end = text.length
      const raw = text.slice(i, end).trim()
      values.push(raw === 'NULL' ? null : Number(raw))
      i = end
    }
  }
  return values
}

function parseRows(): Record<string, Value>[] {
  const insert = sql.match(/INSERT INTO public\.foods \(([^)]*)\)\s*VALUES([\s\S]*?)ON CONFLICT/)
  if (!insert) throw new Error('INSERT INTO public.foods … ON CONFLICT não encontrado')
  const columns = insert[1].split(',').map((c) => c.trim())
  return insert[2]
    .split('\n')
    .map((line) => line.replace(/--.*$/, '').trim())
    .filter((line) => line.startsWith('('))
    .map((line) => {
      const body = line.replace(/,$/, '').replace(/^\(/, '').replace(/\)$/, '')
      const values = parseTuple(body)
      expect(values).toHaveLength(columns.length)
      return Object.fromEntries(columns.map((c, idx) => [c, values[idx]]))
    })
}

// Folhosas e hortaliças de baixíssima energia: na TACO o carboidrato é calculado
// por diferença e inclui a fibra alimentar, que não rende 4 kcal/g. Nesses itens a
// fibra pesa tanto que 4/4/9 superestima mais de 20%. Valores conferidos na fonte.
const ATWATER_EXCEPTIONS: Record<string, string> = {
  alface: 'TACO 78: 11 kcal, carboidrato 1,7 g inclui 1,8 g de fibra',
  tomate: 'TACO 157: 15 kcal, carboidrato 3,1 g inclui 1,2 g de fibra',
  brocolis_cozido: 'TACO 100: 25 kcal, carboidrato 4,4 g inclui 3,4 g de fibra',
}

describe('037_foods_scanner_reference', () => {
  const rows = parseRows()

  it('tem linhas', () => {
    expect(rows.length).toBeGreaterThan(30)
  })

  it('toda linha tem scanner_key snake_case único, external_id e fiber_g', () => {
    const keys = rows.map((r) => r.scanner_key)
    expect(new Set(keys).size).toBe(keys.length)
    const names = rows.map((r) => r.name)
    expect(new Set(names).size).toBe(names.length)
    for (const r of rows) {
      expect(r.scanner_key).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/)
      expect(r.source).toBe('TACO')
      expect(r.external_id).toMatch(/^\d+$/)
      expect(typeof r.fiber_g).toBe('number')
      expect(r.fiber_g as number).toBeGreaterThanOrEqual(0)
      for (const col of ['calories', 'protein_g', 'carbs_g', 'fat_g'] as const) {
        expect(typeof r[col], `${r.scanner_key}.${col}`).toBe('number')
      }
    }
  })

  it('kcal confere com 4/4/9 dentro de 20%', () => {
    const failures: string[] = []
    for (const r of rows) {
      const key = r.scanner_key as string
      const kcal = r.calories as number
      const atwater =
        4 * (r.protein_g as number) + 4 * (r.carbs_g as number) + 9 * (r.fat_g as number)
      const ok = Math.abs(kcal - atwater) <= 0.2 * kcal
      if (key in ATWATER_EXCEPTIONS) {
        // A exceção só vale enquanto for necessária.
        expect(ok, `${key} não precisa mais de exceção`).toBe(false)
      } else if (!ok) {
        failures.push(`${key}: ${kcal} kcal vs 4/4/9 = ${atwater.toFixed(1)}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('serving_label e serving_size_g vêm juntos e serving_size_g fica entre 5 e 500', () => {
    for (const r of rows) {
      expect(r.serving_label === null, `${r.scanner_key}`).toBe(r.serving_size_g === null)
      if (r.serving_size_g !== null) {
        expect(Number.isInteger(r.serving_size_g), `${r.scanner_key}`).toBe(true)
        expect(r.serving_size_g as number).toBeGreaterThanOrEqual(5)
        expect(r.serving_size_g as number).toBeLessThanOrEqual(500)
        expect(r.serving_label).toBe((r.serving_label as string).toLowerCase())
        expect(r.serving_unit).toBe('g')
      }
    }
  })

  it('frutas com parte não comestível não usam unidade inteira', () => {
    // TACO é por 100 g de parte comestível; unidade inteira inclui casca, caroço ou semente.
    const keys = ['banana_prata', 'laranja', 'mamao_papaia', 'abacate', 'melancia', 'manga']
    for (const key of keys) {
      const r = rows.find((row) => row.scanner_key === key)
      expect(r, key).toBeDefined()
      if (r!.serving_label !== null) {
        expect(r!.serving_label, key).not.toMatch(/unidade|banda|metade/)
      }
    }
  })
})
