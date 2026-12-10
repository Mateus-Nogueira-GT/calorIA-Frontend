import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { kvStorage } from '@shared/services/storage';
import { normalizeReferralCode } from '@shared/services/referrals.service';

/** Links de verdade são curtos; acima disso nem tenta (entrada hostil ou colada errada). */
const MAX_URL_LENGTH = 2048;

/** decodeURIComponent lança com escape quebrado (`%E0%A4%A`): vira null. */
function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/**
 * Aceita `…/convite?c=CODIGO` (web e universal link) e `caloria://convite?c=CODIGO`.
 *
 * Total: nunca lança. A query é lida à mão, sem URL/URLSearchParams — no React
 * Native o parser nativo lança com link malformado e derrubava o app.
 */
export function referralCodeFromURL(url: string): string | null {
  try {
    if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return null;
    const match = /^(?:https?:\/\/[^/?#]+\/convite\/?|caloria:\/\/convite\/?)\?([^#]*)(?:#.*)?$/.exec(url);
    if (!match) return null;
    for (const pair of match[1].split('&')) {
      const eq = pair.indexOf('=');
      if (eq === -1 || safeDecode(pair.slice(0, eq)) !== 'c') continue;
      const raw = safeDecode(pair.slice(eq + 1));
      // Como URLSearchParams.get: vale o primeiro `c`.
      return raw ? normalizeReferralCode(raw) : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Código de indicação dentro de um texto colado no cadastro: um link
 * `/convite?c=` no meio do texto, o símbolo logo depois da palavra "cupom"
 * ("Usa meu cupom K7MX3P e ganha…") ou o texto inteiro normalizado. null se
 * nada vale — quem chama nunca confere nem resgata um código inválido.
 */
export function extractReferralCode(text: string): string | null {
  try {
    if (typeof text !== 'string' || text.length > MAX_URL_LENGTH) return null;
    for (const candidate of text.match(/(?:https?|caloria):\/\/\S+/gi) ?? []) {
      const code = referralCodeFromURL(candidate.replace(/[.,;:!?)\]}>"'»]+$/, ''));
      if (code) return code;
    }
    const afterWord = /\bcupom\b\s*:?\s*([^\s.,;:!?]+(?:-[^\s.,;:!?]+)?)/i.exec(text);
    const fromWord = afterWord ? normalizeReferralCode(afterWord[1]) : null;
    if (fromWord) return fromWord;
    return normalizeReferralCode(text.trim());
  } catch {
    return null;
  }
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
