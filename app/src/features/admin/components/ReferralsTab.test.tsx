import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { adminService } from '@shared/services/admin.service';
import { ReferralsTab } from './ReferralsTab';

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

beforeEach(() => {
  jest.clearAllMocks();
  referrals.mockResolvedValue([row('a'), row('b', { disabled: true })]);
});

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
  referrals.mockResolvedValueOnce([]);
  const empty = render(<ReferralsTab />);
  await flush();
  expect(empty.getByText('Nenhuma indicação encontrada.')).toBeTruthy();
  referrals.mockRejectedValueOnce(new Error('x'));
  const failed = render(<ReferralsTab />);
  await flush();
  expect(failed.getByText('Não foi possível carregar as indicações')).toBeTruthy();
});
