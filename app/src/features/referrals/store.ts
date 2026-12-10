import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { kvStorage } from '@shared/services/storage';
import { normalizeReferralCode } from '@shared/services/referrals.service';

/** Aceita `…/convite?c=CODIGO` (web e universal link) e `caloria://convite?c=CODIGO`. */
export function referralCodeFromURL(url: string): string | null {
  const match = /^(?:https?:\/\/[^/?#]+\/convite\/?|caloria:\/\/convite\/?)\?([^#]*)(?:#.*)?$/.exec(url);
  if (!match) return null;
  const raw = new URLSearchParams(match[1]).get('c');
  return raw ? normalizeReferralCode(raw) : null;
}

/** Cupom que o próprio usuário confirmou no ProfileSetup e que falhou por rede, 5xx ou 429. */
export interface ReferralRetry {
  code: string;
  userId: string;
}

interface ReferralState {
  /** Cupom do link: só é oferecido no ProfileSetup, nunca resgatado sem confirmação. */
  code: string | null;
  /** Nova tentativa silenciosa, só para o mesmo usuário. */
  retry: ReferralRetry | null;
  hydrated: boolean;
  setCode: (code: string | null) => void;
  setRetry: (retry: ReferralRetry | null) => void;
  /** Logout: nada do cupom passa para a próxima conta do aparelho. */
  clear: () => void;
}
/** Cupom pendente de um link e nova tentativa do cupom confirmado. */
export const useReferralStore = create<ReferralState>()(
  persist(
    (set) => ({
      code: null,
      retry: null,
      hydrated: false,
      setCode: (code) => set({ code }),
      setRetry: (retry) => set({ retry }),
      clear: () => set({ code: null, retry: null }),
    }),
    {
      name: 'caloria:pending-referral',
      storage: createJSONStorage(() => kvStorage),
      partialize: ({ code, retry }) => ({ code, retry }),
      onRehydrateStorage: () => () => useReferralStore.setState({ hydrated: true }),
    },
  ),
);
