import { inviteTokenFromURL } from '@features/invites/store';
import { extractReferralCode, referralCodeFromURL, useReferralStore } from './store';

const base = 'https://app.caloriaoficial.com.br';
it.each([
  [`${base}/convite?c=k7mx3p`, 'K7MX3P'],
  [`${base}/convite/?c=K7MX3P`, 'K7MX3P'],
  ['caloria://convite?c=K7MX3P', 'K7MX3P'],
  [`${base}/convite#${'a'.repeat(43)}`, null],
  [`${base}/outra?c=K7MX3P`, null],
  [`${base}/convite?c=K7MX30`, null],
  ['not a url', null],
  [`${base}/convite?x=1&c=K7MX3P&y`, 'K7MX3P'],
  [`${base}/convite?c=K7M%20X3P`, 'K7MX3P'],
  [`${base}/convite?c=K7MX3P#frag`, 'K7MX3P'],
])('referralCodeFromURL(%s)', (url, expected) => expect(referralCodeFromURL(url)).toBe(expected));

describe('links malformados nunca lançam (parser de URL do React Native)', () => {
  const OriginalURLSearchParams = global.URLSearchParams;
  const OriginalURL = global.URL;
  beforeEach(() => {
    // Como no Hermes/RN 0.85: o parser nativo pode lançar com entrada estranha.
    // Com ele quebrado de propósito, o parser do cupom não pode depender dele.
    global.URLSearchParams = jest.fn(() => {
      throw new Error('URLSearchParams.get is not implemented');
    }) as unknown as typeof URLSearchParams;
    global.URL = jest.fn(() => {
      throw new TypeError('Invalid URL');
    }) as unknown as typeof URL;
  });
  afterEach(() => {
    global.URLSearchParams = OriginalURLSearchParams;
    global.URL = OriginalURL;
  });

  it.each([
    ['escape quebrado', 'https://x/convite?c=%E0%A4%A', null],
    ['c sem valor', 'caloria://convite?c', null],
    ['c vazio', 'caloria://convite?c=', null],
    ['só separadores', 'caloria://convite?=&&=', null],
    ['só dois-pontos', '::::', null],
    ['vazio', '', null],
    ['5000 "%"', `${base}/convite?c=${'%'.repeat(5000)}`, null],
    ['100 mil letras', `${base}/convite?c=${'A'.repeat(100000)}`, null],
    ['10 mil parâmetros (longo demais)', `${base}/convite?${'c=K7MX3P&'.repeat(10000)}`, null],
    ['vários parâmetros', `${base}/convite?utm=a%20b&c=K7MX3P&c=AAAAAA`, 'K7MX3P'],
    ['esquema próprio', 'caloria://convite?c=k7mx3p', 'K7MX3P'],
  ])('referralCodeFromURL: %s', (_label, url, expected) => {
    expect(() => referralCodeFromURL(url)).not.toThrow();
    expect(referralCodeFromURL(url)).toBe(expected);
  });

  it.each([
    ['escape quebrado', 'https://x/convite?c=%E0%A4%A'],
    ['c sem valor', 'caloria://convite?c'],
    ['só dois-pontos', '::::'],
    ['100 mil letras', 'x'.repeat(100000)],
  ])(
    'inviteTokenFromURL não lança: %s',
    (_label, url) => {
      expect(() => inviteTokenFromURL(url)).not.toThrow();
      expect(inviteTokenFromURL(url)).toBeNull();
    },
  );

  it('referralCodeFromURL com valor que não é texto devolve null', () => {
    expect(referralCodeFromURL(undefined as unknown as string)).toBeNull();
  });
});

it('stores the pending code', () => {
  useReferralStore.getState().setCode('K7MX3P');
  expect(useReferralStore.getState().code).toBe('K7MX3P');
  useReferralStore.getState().setCode(null);
  expect(useReferralStore.getState().code).toBeNull();
});

it('guarda a nova tentativa com o dono e persiste código e nova tentativa', () => {
  useReferralStore.getState().setRetry({ code: 'K7MX3P', userId: 'u1' });
  expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: 'u1' });
  const partialize = useReferralStore.persist.getOptions().partialize!;
  expect(partialize(useReferralStore.getState())).toEqual({
    code: null,
    retry: { code: 'K7MX3P', userId: 'u1' },
  });
  useReferralStore.getState().setRetry(null);
  expect(useReferralStore.getState().retry).toBeNull();
});

describe('extractReferralCode (texto colado no passo do cupom)', () => {
  it.each([
    ['só o código', 'K7MX3P', 'K7MX3P'],
    ['minúsculas e espaço', ' k7m x3p ', 'K7MX3P'],
    ['com hífen', 'K7M-X3P', 'K7MX3P'],
    [
      'mensagem de compartilhar inteira',
      'Use meu cupom K7M2QX no calorIA: https://app.caloriaoficial.com.br/convite?c=K7M2QX',
      'K7M2QX',
    ],
    ['link sozinho', 'https://app.caloriaoficial.com.br/convite?c=k7mx3p', 'K7MX3P'],
    ['link com pontuação depois', 'entra aqui: caloria://convite?c=K7MX3P.', 'K7MX3P'],
    ['palavra cupom antes do código', 'Usa meu cupom K7MX3P e ganha 15 créditos!', 'K7MX3P'],
    ['cupom com dois-pontos', 'Cupom: k7mx3p', 'K7MX3P'],
    ['40 caracteres de lixo', 'x'.repeat(40), null],
    ['frase sem código', 'não tenho', null],
    ['código fora do alfabeto', 'K7MX30', null],
    ['cupom seguido de lixo', 'meu cupom é esse aqui', null],
    ['vazio', '', null],
  ])('%s', (_label, text, expected) => expect(extractReferralCode(text)).toBe(expected));
});
