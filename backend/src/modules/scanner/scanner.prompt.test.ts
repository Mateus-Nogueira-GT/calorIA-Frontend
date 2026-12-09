import { describe, expect, it } from 'vitest'
import { VISION_SYSTEM_PROMPT, VISION_SYSTEM_PROMPT_V4 } from './scanner.prompt.js'

describe('prompt v4', () => {
  it('pede referência de escala, volume e densidade', () => {
    for (const term of ['scaleReference', 'volume', 'densidade']) {
      expect(VISION_SYSTEM_PROMPT_V4).toContain(term)
    }
    for (const value of ['prato', 'talher', 'copo', 'embalagem', 'mao', 'recipiente', 'nenhuma']) {
      expect(VISION_SYSTEM_PROMPT_V4).toContain(`\`${value}\``)
    }
    expect(VISION_SYSTEM_PROMPT_V4.split('## PESO')[1]).not.toContain('mão')
  })

  it('mantém as regras do v3', () => {
    expect(VISION_SYSTEM_PROMPT_V4.startsWith(VISION_SYSTEM_PROMPT)).toBe(true)
    expect(VISION_SYSTEM_PROMPT_V4).toContain(
      'Não assuma 100 g nem uma porção individual quando a foto mostrar uma panela ou travessa inteira.',
    )
    expect(VISION_SYSTEM_PROMPT_V4).toContain('Preparações misturadas')
  })

  it('mapeia objetos para os valores do enum', () => {
    for (const s of ['→ `embalagem`', '→ `recipiente`', '→ `talher`', '→ `copo`']) {
      expect(VISION_SYSTEM_PROMPT_V4).toContain(s)
    }
  })

  it('traz as medidas de referência e a regra de confiança', () => {
    for (const s of ['24–27 cm', '18–20 cm', '19 cm', '16 cm', '190 ml', '350 ml', '0,6']) {
      expect(VISION_SYSTEM_PROMPT_V4).toContain(s)
    }
  })
})
