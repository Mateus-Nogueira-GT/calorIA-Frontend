import { useEffect, useRef } from 'react';
import { referralsService } from '@shared/services/referrals.service';
import { useAuthStore } from '@features/auth/store';
import { useReferralStore } from './store';
import { useReferralsEnabled } from './useReferralsEnabled';

/** Recusas definitivas do servidor: a nova tentativa não adianta. */
const FINAL_STATUSES = [400, 409, 410, 422];

/**
 * Cupom do link e nova tentativa depois do cadastro.
 *
 * - O cupom do link só é oferecido no ProfileSetup. Com o perfil completo e
 *   logado, o ProfileSetup já passou (ou não se aplica): o código é apagado sem
 *   resgatar, inclusive para quem já tinha conta e tocou no link de um amigo.
 * - A nova tentativa silenciosa só reenvia o cupom que o MESMO usuário confirmou
 *   no ProfileSetup. Uma vez por abertura do app: sucesso ou 400/409/410/422
 *   descartam; 401/429/rede/5xx mantêm para a próxima abertura.
 */
export function usePendingReferralRetry(): void {
  const authenticated = useAuthStore((s) => s.isAuthenticated);
  const profileComplete = useAuthStore((s) => s.profileComplete);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const hydrated = useReferralStore((s) => s.hydrated);
  const code = useReferralStore((s) => s.code);
  const retry = useReferralStore((s) => s.retry);
  const enabled = useReferralsEnabled();
  const attempted = useRef<string | null>(null);
  const sessionReady = authenticated && profileComplete === true && hydrated;

  useEffect(() => {
    if (sessionReady && code) useReferralStore.getState().setCode(null);
  }, [sessionReady, code]);

  useEffect(() => {
    if (!sessionReady || !enabled || !retry || !userId || retry.userId !== userId) return;
    const key = `${retry.userId}:${retry.code}`;
    if (attempted.current === key) return;
    attempted.current = key;
    const clearIfSame = () => {
      const current = useReferralStore.getState().retry;
      if (current && current.userId === retry.userId && current.code === retry.code) {
        useReferralStore.getState().setRetry(null);
      }
    };
    referralsService
      .redeem(retry.code)
      .then(clearIfSame)
      .catch((error: unknown) => {
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (typeof status === 'number' && FINAL_STATUSES.includes(status)) clearIfSame();
      });
  }, [sessionReady, enabled, retry, userId]);
}
