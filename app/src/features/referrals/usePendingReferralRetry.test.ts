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

const USER = { id: 'u1', name: 'Ana', email: 'a@e.test' };
const RETRY = { code: 'K7M2QX', userId: 'u1' };

function setup(
  over: {
    auth?: boolean;
    complete?: boolean | null;
    hydrated?: boolean;
    code?: string | null;
    retry?: { code: string; userId: string } | null;
  } = {},
) {
  useAuthStore.setState({
    isAuthenticated: over.auth ?? true,
    user: (over.auth ?? true) ? USER : null,
    profileComplete: over.complete === undefined ? true : over.complete,
  });
  useReferralStore.setState({
    hydrated: over.hydrated ?? true,
    code: over.code === undefined ? null : over.code,
    retry: over.retry === undefined ? RETRY : over.retry,
  });
}
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  jest.clearAllMocks();
  resetReferralsEnabledCache();
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  redeem.mockResolvedValue({ granted: true });
});

it('reenvia o cupom confirmado pelo mesmo usuário; sucesso limpa a nova tentativa', async () => {
  setup();
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().retry).toBeNull());
  expect(redeem).toHaveBeenCalledWith('K7M2QX');
});

it.each([400, 409, 410, 422])('erro %s limpa a nova tentativa', async (status) => {
  setup();
  redeem.mockRejectedValue({ response: { status } });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().retry).toBeNull());
});

it.each([
  ['401', { response: { status: 401 } }],
  ['429', { response: { status: 429 } }],
  ['503', { response: { status: 503 } }],
  ['rede', new Error('Network Error')],
])('erro %s mantém a nova tentativa', async (_n, error) => {
  setup();
  redeem.mockRejectedValue(error);
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1));
  await settle();
  expect(useReferralStore.getState().retry).toEqual(RETRY);
});

it('nova tentativa de outro usuário não é reenviada', async () => {
  setup({ retry: { code: 'K7M2QX', userId: 'outra-conta' } });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(config).toHaveBeenCalled());
  await settle();
  expect(redeem).not.toHaveBeenCalled();
});

it('usuário com perfil completo que toca num link: não resgata e apaga o cupom do link', async () => {
  setup({ code: 'K7M2QX', retry: null });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().code).toBeNull());
  await settle();
  expect(redeem).not.toHaveBeenCalled();
});

it('link recebido com o app aberto também é apagado', async () => {
  setup({ retry: null });
  renderHook(() => usePendingReferralRetry());
  await settle();
  act(() => useReferralStore.getState().setCode('K7M2QX'));
  await waitFor(() => expect(useReferralStore.getState().code).toBeNull());
  expect(redeem).not.toHaveBeenCalled();
});

it('apaga o cupom do link mesmo com a função desligada', async () => {
  config.mockResolvedValue({ enabled: false, rewardCredits: 15 });
  setup({ code: 'K7M2QX', retry: null });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(useReferralStore.getState().code).toBeNull());
});

it.each([
  ['deslogado', { auth: false }],
  ['perfil incompleto (ProfileSetup ainda vai ler)', { complete: false }],
  ['perfil não verificado', { complete: null }],
  ['store não hidratado', { hydrated: false }],
])('mantém o cupom do link: %s', async (_n, over) => {
  setup({ code: 'K7M2QX', retry: null, ...over });
  renderHook(() => usePendingReferralRetry());
  await settle();
  expect(useReferralStore.getState().code).toBe('K7M2QX');
});

it.each([
  ['deslogado', { auth: false }],
  ['perfil incompleto', { complete: false }],
  ['perfil não verificado', { complete: null }],
  ['store não hidratado', { hydrated: false }],
  ['sem nova tentativa', { retry: null }],
])('não chama redeem: %s', async (_n, over) => {
  setup(over);
  renderHook(() => usePendingReferralRetry());
  await settle();
  expect(redeem).not.toHaveBeenCalled();
});

it('não chama redeem com a função desligada', async () => {
  setup();
  config.mockResolvedValue({ enabled: false, rewardCredits: 15 });
  renderHook(() => usePendingReferralRetry());
  await waitFor(() => expect(config).toHaveBeenCalled());
  await settle();
  expect(redeem).not.toHaveBeenCalled();
  expect(useReferralStore.getState().retry).toEqual(RETRY);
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
  await settle();
  expect(redeem).not.toHaveBeenCalled();
  act(() => onChange('active'));
  await waitFor(() => expect(redeem).toHaveBeenCalledWith('K7M2QX'));
  spy.mockRestore();
});
