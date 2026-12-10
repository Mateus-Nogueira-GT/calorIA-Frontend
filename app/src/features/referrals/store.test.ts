import { referralCodeFromURL, useReferralStore } from './store';

const base = 'https://app.caloriaoficial.com.br';
it.each([
  [`${base}/convite?c=k7mx3p`, 'K7MX3P'],
  [`${base}/convite/?c=K7MX3P`, 'K7MX3P'],
  ['caloria://convite?c=K7MX3P', 'K7MX3P'],
  [`${base}/convite#${'a'.repeat(43)}`, null],
  [`${base}/outra?c=K7MX3P`, null],
  [`${base}/convite?c=K7MX30`, null],
  ['not a url', null],
])('referralCodeFromURL(%s)', (url, expected) => expect(referralCodeFromURL(url)).toBe(expected));

it('stores the pending code', () => {
  useReferralStore.getState().setCode('K7MX3P');
  expect(useReferralStore.getState().code).toBe('K7MX3P');
  useReferralStore.getState().setCode(null);
  expect(useReferralStore.getState().code).toBeNull();
});
