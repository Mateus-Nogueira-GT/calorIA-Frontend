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

interface ReferralState {
  code: string | null;
  hydrated: boolean;
  setCode: (code: string | null) => void;
}
/** Cupom pendente de um link; só é resgatado depois que a pessoa confirma na tela própria. */
export const useReferralStore = create<ReferralState>()(
  persist(
    (set) => ({
      code: null,
      hydrated: false,
      setCode: (code) => set({ code }),
    }),
    {
      name: 'caloria:pending-referral',
      storage: createJSONStorage(() => kvStorage),
      partialize: ({ code }) => ({ code }),
      onRehydrateStorage: () => () => useReferralStore.setState({ hydrated: true }),
    },
  ),
);
