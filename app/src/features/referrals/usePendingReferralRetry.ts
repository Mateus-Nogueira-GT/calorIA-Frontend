import { useEffect, useRef } from 'react';
import { referralsService } from '@shared/services/referrals.service';
import { useAuthStore } from '@features/auth/store';
import { useReferralStore } from './store';
import { useReferralsEnabled } from './useReferralsEnabled';

/**
 * Nova tentativa silenciosa do cupom guardado após falha de rede no cadastro.
 * Uma vez por abertura do app: sucesso ou erro HTTP 4xx descartam o cupom;
 * rede/5xx o mantêm para a próxima abertura.
 */
export function usePendingReferralRetry(): void {
  const authenticated = useAuthStore((s) => s.isAuthenticated);
  const profileComplete = useAuthStore((s) => s.profileComplete);
  const hydrated = useReferralStore((s) => s.hydrated);
  const code = useReferralStore((s) => s.code);
  const enabled = useReferralsEnabled();
  const attempted = useRef(false);

  useEffect(() => {
    if (attempted.current) return;
    if (!authenticated || profileComplete !== true || !hydrated || !code || !enabled) return;
    attempted.current = true;
    referralsService
      .redeem(code)
      .then(() => useReferralStore.getState().setCode(null))
      .catch((error: unknown) => {
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (typeof status === 'number' && status >= 400 && status < 500) {
          useReferralStore.getState().setCode(null);
        }
      });
  }, [authenticated, profileComplete, hydrated, code, enabled]);
}
