import type { FastifyError, FastifyInstance } from 'fastify'
import { AppError } from '../../shared/errors.js'

/** Recusas do resgate e da validação do cupom (tabela de erros da spec de 09/12/2026). */
export const REFERRAL_ERRORS = {
  REFERRAL_CODE_UNAVAILABLE: { status: 410, message: 'Cupom inválido ou desativado.' },
  REFERRAL_SELF: {
    status: 422,
    message: 'Este cupom é seu: ele serve para indicar outras pessoas.',
  },
  REFERRAL_ACCOUNT_NOT_NEW: { status: 409, message: 'O cupom vale só para contas novas.' },
  WELCOME_ALREADY_CLAIMED: { status: 409, message: 'Você já recebeu um bônus de boas-vindas.' },
  REFERRAL_PROFILE_INCOMPLETE: { status: 409, message: 'Termine o cadastro para usar o cupom.' },
} as const

export type ReferralErrorCode = keyof typeof REFERRAL_ERRORS

export class ReferralError extends AppError {
  constructor(code: ReferralErrorCode) {
    super(REFERRAL_ERRORS[code].status, code, REFERRAL_ERRORS[code].message)
    this.name = 'ReferralError'
  }
}

/** Rotas do cupom: erros conhecidos viram { error, message }; falha de banco vira 503. */
export function registerReferralErrors(f: FastifyInstance) {
  f.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError)
      return reply.status(error.statusCode).send({ error: error.code, message: error.message })
    if (error.validation)
      return reply
        .status(400)
        .send({ error: 'VALIDATION_ERROR', message: 'Dados inválidos na requisição' })
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500)
      return reply.status(error.statusCode).send({
        error: error.statusCode === 401 ? 'UNAUTHORIZED' : error.code,
        message: error.message,
      })
    f.log.error({ err: error, url: request.url }, 'Referral coupon unavailable')
    return reply.status(503).send({
      error: 'REFERRALS_UNAVAILABLE',
      message: 'Não foi possível usar o cupom agora. Tente novamente.',
    })
  })
}
