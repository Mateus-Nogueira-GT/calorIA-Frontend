import { act, renderHook, waitFor } from '@testing-library/react-native';
import { referralsService } from '@shared/services/referrals.service';
import { useAuthStore } from '@features/auth/store';
import { useReferralStore } from './store';
import { usePendingReferralRetry } from './usePendingReferralRetry';
import { resetReferralsEnabledCache } from './useReferralsEnabled';

jest.mock('@shared/services/referrals.service', () => ({
  referralsService: { fetchConfig: jest.fn(), redeem: jest.fn() },
}));
const config = referralsService.fetchConfig as jest.Mock;
const redeem = referralsService.redeem as jest.Mock;

function setup(over: { auth?: boolean; complete?: boolean | null; hydrated?: boolean; code?: string | null } = {}) {
  useAuthStore.setState({
    isAuthenticated: over.auth ?? true,
    profileComplete: over.complete === undefined ? true : over.complete,
  });
  useReferralStore.setState({
    hydrated: over.hydrated ?? true,
    code: over.code === undefined ? 'K7M2QX' : over.code,
  });
}
beforeEach(() => {
  jest.clearAllMocks();
  resetReferralsEnabledCache();
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  redeem.mockResolvedValue({ granted: true });
});

it('sucesso limpa o cupom pendente', async () => {
  setup();
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().code).toBeNull());
  expect(redeem).toHaveBeenCalledWith('K7M2QX');
});

it('erro 4xx limpa o cupom pendente', async () => {
  setup();
  redeem.mockRejectedValue({ response: { status: 409 } });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().code).toBeNull());
});

it('erro de rede mantém o cupom', async () => {
  setup();
  redeem.mockRejectedValue(new Error('Network Error'));
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(useReferralStore.getState().code).toBe('K7M2QX');
});

it('erro 5xx mantém o cupom', async () => {
  setup();
  redeem.mockRejectedValue({ response: { status: 503 } });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(useReferralStore.getState().code).toBe('K7M2QX');
});

it.each([
  ['deslogado', { auth: false }],
  ['perfil incompleto', { complete: false }],
  ['perfil não verificado', { complete: null }],
  ['store não hidratado', { hydrated: false }],
  ['sem cupom', { code: null }],
])('não chama redeem: %s', async (_n, over) => {
  setup(over);
  renderHook(() => usePendingReferralRetry());
  await new Promise((r) => setTimeout(r, 20));
  expect(redeem).not.toHaveBeenCalled();
});

it('não chama redeem com a função desligada', async () => {
  setup();
  config.mockResolvedValue({ enabled: false, rewardCredits: 15 });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(config).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(redeem).not.toHaveBeenCalled();
  expect(useReferralStore.getState().code).toBe('K7M2QX');
});

it('config falhou: não marca tentativa e resgata quando a config se recupera', async () => {
  setup();
  config.mockRejectedValueOnce(new Error('offline'));
  let onChange: (s: string) => void = () => {};
  const { AppState } = jest.requireActual('react-native');
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, cb: (s: string) => void) => {
    onChange = cb;
    return { remove: jest.fn() };
  }) as never);
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(config).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 20));
  expect(redeem).not.toHaveBeenCalled();
  act(() => onChange('active'));
  await waitFor(() => expect(redeem).toHaveBeenCalledWith('K7M2QX'));
  spy.mockRestore();
});
