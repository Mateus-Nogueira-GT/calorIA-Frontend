import { act, renderHook, waitFor } from '@testing-library/react-native';
import { referralsService } from '@shared/services/referrals.service';
import { resetReferralsEnabledCache, useReferralsEnabled } from './useReferralsEnabled';

jest.mock('@shared/services/referrals.service', () => ({
  referralsService: { config: jest.fn() },
}));
const config = referralsService.config as jest.Mock;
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

it('consulta a config uma vez por sessão', async () => {
  config.mockResolvedValue({ enabled: true, rewardCredits: 15 });
  const a = renderHook(() => useReferralsEnabled());
  await waitFor(() => expect(a.result.current).toBe(true));
  const b = renderHook(() => useReferralsEnabled());
  await act(async () => {});
  expect(b.result.current).toBe(true);
  expect(config).toHaveBeenCalledTimes(1);
});
