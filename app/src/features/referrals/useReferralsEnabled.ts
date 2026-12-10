import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { referralsService } from '@shared/services/referrals.service';

// Só resultados bem-sucedidos entram no cache; falha deixa tudo vazio para a
// próxima montagem ou volta ao primeiro plano tentar de novo.
let resolved: boolean | null = null;
let inflight: Promise<boolean | null> | null = null;

function loadEnabled(): Promise<boolean | null> {
  if (resolved !== null) return Promise.resolve(resolved);
  if (!inflight) {
    inflight = referralsService
      .fetchConfig()
      .then((c) => {
        resolved = c.enabled === true;
        return resolved;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/**
 * Mesmo cache do hook (uma chamada a /referrals/config por sessão quando dá
 * certo). Nunca lança: falha vira false, sem entrar no cache.
 */
export function loadReferralsEnabled(): Promise<boolean> {
  return loadEnabled().then((value) => value === true);
}

/** Só para testes. */
export function resetReferralsEnabledCache(): void {
  resolved = null;
  inflight = null;
}

/** true/false quando a config foi lida; null enquanto desconhecida (carregando ou falhou). */
export function useReferralsConfigState(): boolean | null {
  const [state, setState] = useState<boolean | null>(resolved);
  useEffect(() => {
    let active = true;
    const check = () => {
      void loadEnabled().then((value) => {
        if (active && value !== null) setState(value);
      });
    };
    check();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return state;
}

/** Indique e ganhe ligado no servidor. false até a config chegar com sucesso. */
export function useReferralsEnabled(): boolean {
  return useReferralsConfigState() === true;
}
