import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { referralsService } from '@shared/services/referrals.service';
import { resetReferralsEnabledCache, useReferralsEnabled } from './useReferralsEnabled';

jest.mock('@shared/services/referrals.service', () => ({
  referralsService: { fetchConfig: jest.fn() },
}));
const config = referralsService.fetchConfig as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  resetReferralsEnabledCache();
});

it('é false até a config chegar e depois reflete enabled', async () => {
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  const { result } = renderHook(() => useReferralsEnabled());
  expect(result.current).toBe(false);
  await waitFor(() => expect(result.current).toBe(true));
});

it('consulta a config uma vez por sessão quando deu certo', async () => {
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  const a = renderHook(() => useReferralsEnabled());
  await waitFor(() => expect(a.result.current).toBe(true));
  const b = renderHook(() => useReferralsEnabled());
  await act(async () => {});
  expect(b.result.current).toBe(true);
  expect(config).toHaveBeenCalledTimes(1);
});

it('falha não fica em cache: nova montagem tenta de novo', async () => {
  config.mockRejectedValueOnce(new Error('offline'));
  const a = renderHook(() => useReferralsEnabled());
  await waitFor(() => expect(config).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(a.result.current).toBe(false);
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  const b = renderHook(() => useReferralsEnabled());
  await waitFor(() => expect(b.result.current).toBe(true));
  expect(config).toHaveBeenCalledTimes(2);
});

it('falha e depois volta ao primeiro plano: liga sem reiniciar', async () => {
  let onChange: (s: string) => void = () => {};
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, cb: (s: string) => void) => {
    onChange = cb;
    return { remove: jest.fn() };
  }) as never);
  config.mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(() => useReferralsEnabled());
  await waitFor(() => expect(config).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(result.current).toBe(false);
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  act(() => onChange('active'));
  await waitFor(() => expect(result.current).toBe(true));
  spy.mockRestore();
});
