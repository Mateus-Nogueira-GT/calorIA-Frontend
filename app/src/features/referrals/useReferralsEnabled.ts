import { useEffect, useState } from 'react';
import { referralsService } from '@shared/services/referrals.service';

let cached: Promise<boolean> | null = null;
let resolved: boolean | null = null;

function loadEnabled(): Promise<boolean> {
  if (!cached) {
    cached = referralsService
      .config()
      .then((c) => c.enabled === true)
      .catch(() => false)
      .then((enabled) => {
        resolved = enabled;
        return enabled;
      });
  }
  return cached;
}

/** Só para testes. */
export function resetReferralsEnabledCache(): void {
  cached = null;
  resolved = null;
}

/** Indique e ganhe ligado no servidor. Cache em memória por sessão; false até a config chegar. */
export function useReferralsEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(resolved === true);
  useEffect(() => {
    let active = true;
    void loadEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}
