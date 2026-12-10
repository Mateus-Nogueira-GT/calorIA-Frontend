import api from './api';

export interface ReferralConfig {
  enabled: boolean;
  rewardCredits: number;
}
export interface ReferralSummary {
  code: string;
  url: string;
  shareText: string;
  disabled: boolean;
  monthlyCap: number;
  rewardedThisMonth: number;
  totals: { joined: number; rewarded: number; earnedCredits: number };
  referrals: { firstName: string | null; createdAt: string; rewarded: boolean }[];
}
export interface RedeemResult {
  granted: boolean;
  grant_units: number;
  referrer_rewarded: boolean;
  balance_units: number;
  available_units: number;
}

const CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

/** Mesma regra do backend: maiúsculas, sem espaço/hífen, 6 símbolos do alfabeto sem 0/O/1/I. */
export function normalizeReferralCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export const referralsService = {
  /** Lança em caso de falha: quem precisa distinguir "desligado" de "não sei" usa esta. */
  fetchConfig: (): Promise<ReferralConfig> =>
    api.get<ReferralConfig>('/referrals/config').then((r) => r.data),
  /** Nunca lança; falha vira `enabled: false` (o cadastro não pode travar por isso). */
  config: (): Promise<ReferralConfig> =>
    referralsService.fetchConfig().catch(() => ({ enabled: false, rewardCredits: 15 })),
  me: () => api.get<ReferralSummary>('/referrals/me').then((r) => r.data),
  check: (code: string) =>
    api.post<{ valid: true; code: string }>('/referrals/check', { code }).then((r) => r.data),
  redeem: (code: string) =>
    api.post<RedeemResult>('/referrals/redeem', { code }).then((r) => r.data),
};

export function referralErrorMessage(error: unknown): string | null {
  const response = (
    error as { response?: { status?: number; data?: { error?: string; message?: string } } }
  )?.response;
  if (!response) return null;
  if (response.status === 429) return 'Muitas tentativas. Espere um minuto e tente de novo.';
  if (
    (response.status === 409 || response.status === 410 || response.status === 422) &&
    typeof response.data?.message === 'string'
  )
    return response.data.message;
  return null;
}
