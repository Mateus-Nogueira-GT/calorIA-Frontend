import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../shared/errors.js'
import { REFERRAL_ERRORS, ReferralError, registerReferralErrors } from './referrals.errors.js'

describe('erros do cupom', () => {
  it('têm os códigos, HTTP e mensagens da spec', () => {
    const cases = [
      ['REFERRAL_CODE_UNAVAILABLE', 410, 'Cupom inválido ou desativado.'],
      ['REFERRAL_SELF', 422, 'Este cupom é seu: ele serve para indicar outras pessoas.'],
      ['REFERRAL_ACCOUNT_NOT_NEW', 409, 'O cupom vale só para contas novas.'],
      ['WELCOME_ALREADY_CLAIMED', 409, 'Você já recebeu um bônus de boas-vindas.'],
      ['REFERRAL_PROFILE_INCOMPLETE', 409, 'Termine o cadastro para usar o cupom.'],
    ] as const
    expect(Object.keys(REFERRAL_ERRORS).sort()).toEqual(cases.map((c) => c[0]).sort())
    for (const [code, status, message] of cases) {
      const err = new ReferralError(code)
      expect(err).toBeInstanceOf(AppError)
      expect(err).toMatchObject({ statusCode: status, code, message })
    }
  })

  it('registerReferralErrors responde { error, message } e esconde falhas internas', async () => {
    const f = Fastify()
    registerReferralErrors(f)
    f.get('/self', async () => {
      throw new ReferralError('REFERRAL_SELF')
    })
    f.get('/boom', async () => {
      throw new Error('connection reset')
    })
    const self = await f.inject({ method: 'GET', url: '/self' })
    expect(self.statusCode).toBe(422)
    expect(self.json()).toEqual({
      error: 'REFERRAL_SELF',
      message: 'Este cupom é seu: ele serve para indicar outras pessoas.',
    })
    const boom = await f.inject({ method: 'GET', url: '/boom' })
    expect(boom.statusCode).toBe(503)
    expect(boom.json().error).toBe('REFERRALS_UNAVAILABLE')
    expect(boom.body).not.toContain('connection reset')
    await f.close()
  })
})
