import api from './api';
import { normalizeReferralCode, referralErrorMessage, referralsService } from './referrals.service';

jest.mock('./api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));

const mocked = api as unknown as { get: jest.Mock; post: jest.Mock };

it('normalizes like the backend', () => {
  expect(normalizeReferralCode('k7m x3p')).toBe('K7MX3P');
  expect(normalizeReferralCode('k7m-x3p')).toBe('K7MX3P');
  expect(normalizeReferralCode('K7MX30')).toBeNull();
  expect(normalizeReferralCode('K7MX3')).toBeNull();
});

describe('config', () => {
  it('falls back when the network fails', async () => {
    mocked.get.mockRejectedValueOnce(new Error('network'));
    await expect(referralsService.config()).resolves.toEqual({ enabled: false, rewardCredits: 15 });
  });
  it('fetchConfig rethrows so callers can tell failure from disabled', async () => {
    mocked.get.mockRejectedValueOnce(new Error('network'));
    await expect(referralsService.fetchConfig()).rejects.toThrow('network');
  });
  it('returns the server config', async () => {
    mocked.get.mockResolvedValueOnce({ data: { enabled: true, rewardCredits: 15 } });
    await expect(referralsService.config()).resolves.toEqual({ enabled: true, rewardCredits: 15 });
  });
});

describe('calls', () => {
  it('check and redeem post the code', async () => {
    mocked.post.mockResolvedValueOnce({ data: { valid: true, code: 'K7MX3P' } });
    await expect(referralsService.check('K7MX3P')).resolves.toEqual({ valid: true, code: 'K7MX3P' });
    expect(mocked.post).toHaveBeenCalledWith('/referrals/check', { code: 'K7MX3P' });
    mocked.post.mockResolvedValueOnce({ data: { granted: true } });
    await referralsService.redeem('K7MX3P');
    expect(mocked.post).toHaveBeenCalledWith('/referrals/redeem', { code: 'K7MX3P' });
  });
});

describe('referralErrorMessage', () => {
  const err = (status: number, data: unknown) => ({ response: { status, data } });
  it.each([409, 410, 422])('uses the server message for %s', (s) =>
    expect(referralErrorMessage(err(s, { error: 'X', message: 'Cupom inválido ou desativado.' }))).toBe(
      'Cupom inválido ou desativado.',
    ),
  );
  it('has fixed copy for 429', () =>
    expect(referralErrorMessage(err(429, { error: 'TOO_MANY_REQUESTS' }))).toBe(
      'Muitas tentativas. Espere um minuto e tente de novo.',
    ));
  it('returns null without a response', () => expect(referralErrorMessage(new Error('network'))).toBeNull());
});
