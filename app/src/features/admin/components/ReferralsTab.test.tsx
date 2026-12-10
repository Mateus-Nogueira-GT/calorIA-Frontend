import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { adminService } from '@shared/services/admin.service';
import { REFERRALS_SEARCH_DEBOUNCE_MS, ReferralsTab } from './ReferralsTab';

jest.mock('@shared/services/admin.service', () => ({
  adminService: { referrals: jest.fn(), setReferralDisabled: jest.fn() },
}));
const referrals = adminService.referrals as jest.Mock;
const setDisabled = adminService.setReferralDisabled as jest.Mock;
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  userId: id,
  name: `Pessoa ${id}`,
  email: `${id}@x.test`,
  code: `COD${id}`,
  disabled: false,
  joined: 5,
  rewarded: 3,
  capped: 2,
  earnedCredits: 30,
  ...extra,
});
const flush = () => act(async () => {});

const page = (items: unknown[], hasMore = false) => ({ items, hasMore });

beforeEach(() => {
  jest.clearAllMocks();
  referrals.mockResolvedValue(page([row('a'), row('b', { disabled: true })]));
});
afterEach(() => jest.useRealTimers());

it('lista nome, cupom, entradas, recompensadas, limite e créditos', async () => {
  const screen = render(<ReferralsTab />);
  await flush();
  expect(screen.getByText('Pessoa a')).toBeTruthy();
  expect(screen.getByText(/Cupom CODa/)).toBeTruthy();
  expect(screen.getAllByText(/5 entraram · 3 com crédito · 2 acima do limite/)).toHaveLength(2);
  expect(screen.getByText('Desativar cupom')).toBeTruthy();
  expect(screen.getByText('Reativar cupom')).toBeTruthy();
});

it('Desativar cupom chama a rota e atualiza a linha', async () => {
  setDisabled.mockResolvedValue({ code: 'CODa', disabled: true });
  const screen = render(<ReferralsTab />);
  await flush();
  fireEvent.press(screen.getByText('Desativar cupom'));
  await flush();
  expect(setDisabled).toHaveBeenCalledWith('a', true);
  expect(screen.queryByText('Desativar cupom')).toBeNull();
  expect(screen.getAllByText('Reativar cupom')).toHaveLength(2);
});

it('Reativar cupom chama a rota e atualiza a linha', async () => {
  setDisabled.mockResolvedValue({ code: 'CODb', disabled: false });
  const screen = render(<ReferralsTab />);
  await flush();
  fireEvent.press(screen.getByText('Reativar cupom'));
  await flush();
  expect(setDisabled).toHaveBeenCalledWith('b', false);
  expect(screen.getAllByText('Desativar cupom')).toHaveLength(2);
});

it('mostra erro da ação sem mudar a linha', async () => {
  setDisabled.mockRejectedValue(new Error('x'));
  const screen = render(<ReferralsTab />);
  await flush();
  fireEvent.press(screen.getByText('Desativar cupom'));
  await flush();
  expect(screen.getByText('Não foi possível atualizar o cupom.')).toBeTruthy();
  expect(screen.getByText('Desativar cupom')).toBeTruthy();
});

it('estado vazio e de erro com nova tentativa', async () => {
  referrals.mockResolvedValueOnce(page([]));
  const empty = render(<ReferralsTab />);
  await flush();
  expect(empty.getByText('Nenhuma indicação encontrada.')).toBeTruthy();
  referrals.mockRejectedValueOnce(new Error('x'));
  const failed = render(<ReferralsTab />);
  await flush();
  expect(failed.getByText('Não foi possível carregar as indicações')).toBeTruthy();
});

it('créditos ganhos já vêm em créditos: 3 com crédito = 45 créditos', async () => {
  referrals.mockResolvedValue(page([row('a', { rewarded: 3, capped: 0, joined: 3, earnedCredits: 45 })]));
  const screen = render(<ReferralsTab />);
  await flush();
  expect(screen.getByText(/3 com crédito · 0 acima do limite · 45 créditos ganhos/)).toBeTruthy();
});

it('primeira página sem busca e com offset 0', async () => {
  render(<ReferralsTab />);
  await flush();
  expect(referrals).toHaveBeenCalledWith({ q: undefined, offset: 0 });
});

it('busca por cupom, e-mail ou nome depois de uma pausa na digitação', async () => {
  jest.useFakeTimers();
  const screen = render(<ReferralsTab />);
  await flush();
  referrals.mockClear();
  referrals.mockResolvedValue(page([row('z', { code: 'K7MX3P', name: 'Zé' })]));
  fireEvent.changeText(screen.getByLabelText('Buscar por cupom, e-mail ou nome'), ' k7mx3p ');
  await act(async () => {
    jest.advanceTimersByTime(REFERRALS_SEARCH_DEBOUNCE_MS - 50);
  });
  expect(referrals).not.toHaveBeenCalled();
  await act(async () => {
    jest.advanceTimersByTime(50);
  });
  expect(referrals).toHaveBeenLastCalledWith({ q: 'k7mx3p', offset: 0 });
  expect(screen.getByText('Zé')).toBeTruthy();
  expect(screen.queryByText('Pessoa a')).toBeNull();
});

it('enviar pelo teclado busca na hora, sem esperar a pausa', async () => {
  jest.useFakeTimers();
  const screen = render(<ReferralsTab />);
  await flush();
  referrals.mockClear();
  const input = screen.getByLabelText('Buscar por cupom, e-mail ou nome');
  fireEvent.changeText(input, 'bruna');
  fireEvent(input, 'submitEditing');
  await flush();
  expect(referrals).toHaveBeenCalledWith({ q: 'bruna', offset: 0 });
});

it('Carregar mais pede a próxima página e soma às linhas', async () => {
  referrals.mockResolvedValueOnce(page([row('a'), row('b')], true));
  const screen = render(<ReferralsTab />);
  await flush();
  referrals.mockResolvedValueOnce(page([row('c')], false));
  fireEvent.press(screen.getByText('Carregar mais'));
  await flush();
  expect(referrals).toHaveBeenLastCalledWith({ q: undefined, offset: 2 });
  expect(screen.getByText('Pessoa a')).toBeTruthy();
  expect(screen.getByText('Pessoa c')).toBeTruthy();
  expect(screen.queryByText('Carregar mais')).toBeNull();
});
