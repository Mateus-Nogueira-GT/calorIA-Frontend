import React from 'react';
import { Platform, Share } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { ReferralScreen } from './ReferralScreen';
import { referralsService, type ReferralSummary } from '@shared/services/referrals.service';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('@shared/services/referrals.service', () => ({
  ...jest.requireActual('@shared/services/referrals.service'),
  referralsService: { me: jest.fn(), config: jest.fn() },
}));

const summary: ReferralSummary = {
  code: 'K7M2QX',
  url: 'https://app.caloriaoficial.com.br/convite?c=K7M2QX',
  shareText: 'Use meu cupom K7M2QX no calorIA: https://app.caloriaoficial.com.br/convite?c=K7M2QX',
  disabled: false,
  monthlyCap: 20,
  rewardedThisMonth: 3,
  totals: { joined: 5, rewarded: 4, earnedCredits: 60 },
  referrals: [
    { firstName: 'Ana', createdAt: '2026-12-01T10:00:00Z', rewarded: true },
    { firstName: 'Bia', createdAt: '2026-12-02T10:00:00Z', rewarded: false },
    { firstName: null, createdAt: '2026-12-03T10:00:00Z', rewarded: true },
  ],
};
const me = referralsService.me as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  me.mockResolvedValue(summary);
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
});

it('mostra o cupom e compartilha o texto pronto', async () => {
  const screen = render(<ReferralScreen />);
  expect(await screen.findByText('K7M2QX')).toBeTruthy();
  expect(screen.getByLabelText('Cupom K 7 M 2 Q X')).toBeTruthy();
  fireEvent.press(screen.getByText('Compartilhar'));
  expect(Share.share).toHaveBeenCalledWith({ message: summary.shareText });
});

it('no celular não oferece Copiar cupom nem Copiar link (sem módulo nativo de área de transferência)', async () => {
  const screen = render(<ReferralScreen />);
  await screen.findByText('K7M2QX');
  expect(screen.queryByText('Copiar cupom')).toBeNull();
  expect(screen.queryByText('Copiar link')).toBeNull();
});

describe('web', () => {
  const writeText = jest.fn();
  const webShare = jest.fn();
  let original: string;
  const originalNavigator = global.navigator;
  const setNavigator = (value: Record<string, unknown>) =>
    Object.defineProperty(global, 'navigator', { value, configurable: true });
  beforeEach(() => {
    original = Platform.OS;
    Platform.OS = 'web';
    // Desktop sem Web Share: só a área de transferência.
    setNavigator({ clipboard: { writeText } });
  });
  afterEach(() => {
    Platform.OS = original as never;
    Object.defineProperty(global, 'navigator', { value: originalNavigator, configurable: true });
  });
  it('Copiar cupom copia o código e avisa', async () => {
    writeText.mockResolvedValue(undefined);
    const screen = render(<ReferralScreen />);
    await screen.findByText('K7M2QX');
    fireEvent.press(screen.getByText('Copiar cupom'));
    expect(await screen.findByText('Cupom copiado.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('K7M2QX');
  });
  it('se copiar falhar, orienta a selecionar o cupom', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const screen = render(<ReferralScreen />);
    await screen.findByText('K7M2QX');
    fireEvent.press(screen.getByText('Copiar cupom'));
    expect(await screen.findByText('Selecione o cupom acima para copiá-lo.')).toBeTruthy();
  });
  it('Copiar link copia o endereço do convite e avisa', async () => {
    writeText.mockResolvedValue(undefined);
    const screen = render(<ReferralScreen />);
    await screen.findByText('K7M2QX');
    fireEvent.press(screen.getByText('Copiar link'));
    expect(await screen.findByText('Link copiado.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(summary.url);
  });
  it('sem Web Share, Compartilhar copia a mensagem inteira (sem erro)', async () => {
    writeText.mockResolvedValue(undefined);
    const screen = render(<ReferralScreen />);
    await screen.findByText('K7M2QX');
    fireEvent.press(screen.getByText('Compartilhar'));
    expect(await screen.findByText('Mensagem copiada.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(summary.shareText);
    expect(Share.share).not.toHaveBeenCalled();
    expect(screen.queryByText('Não foi possível compartilhar agora.')).toBeNull();
  });
  it('com Web Share, Compartilhar usa a folha de compartilhar', async () => {
    setNavigator({ clipboard: { writeText }, share: webShare });
    const screen = render(<ReferralScreen />);
    await screen.findByText('K7M2QX');
    fireEvent.press(screen.getByText('Compartilhar'));
    expect(Share.share).toHaveBeenCalledWith({ message: summary.shareText });
    expect(writeText).not.toHaveBeenCalled();
  });
});

it('mostra os números e a lista de indicados', async () => {
  const screen = render(<ReferralScreen />);
  expect(await screen.findByText('Entraram: 5')).toBeTruthy();
  expect(screen.getByText('Com crédito: 4')).toBeTruthy();
  expect(screen.getByText('Você ganhou: 60 créditos')).toBeTruthy();
  expect(screen.getByText('Este mês: 3 de 20 indicações com crédito')).toBeTruthy();
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(screen.getAllByText('+15 créditos')).toHaveLength(2);
  expect(screen.getByText('Sem crédito (teto do mês)')).toBeTruthy();
  expect(screen.getByText('Conta excluída')).toBeTruthy();
});

it('lista vazia mostra convite para compartilhar', async () => {
  me.mockResolvedValue({ ...summary, referrals: [] });
  const screen = render(<ReferralScreen />);
  expect(
    await screen.findByText(
      'Ninguém entrou pelo seu cupom ainda. Compartilhe para ganhar 15 créditos por pessoa.',
    ),
  ).toBeTruthy();
});

it('cupom desativado esconde compartilhar e copiar', async () => {
  me.mockResolvedValue({ ...summary, disabled: true });
  const screen = render(<ReferralScreen />);
  expect(
    await screen.findByText(
      'Seu cupom está desativado. Fale com o suporte se achar que é um engano.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText('Compartilhar')).toBeNull();
  expect(screen.queryByText('Copiar cupom')).toBeNull();
});

it('erro ao carregar mostra Tentar de novo e recarrega', async () => {
  me.mockRejectedValueOnce(new Error('offline'));
  const screen = render(<ReferralScreen />);
  fireEvent.press(await screen.findByText('Tentar de novo'));
  expect(await screen.findByText('K7M2QX')).toBeTruthy();
  expect(me).toHaveBeenCalledTimes(2);
});

it('404 (Indique e ganhe desligado): avisa que não está disponível, sem erro de conexão', async () => {
  me.mockRejectedValueOnce({ response: { status: 404 } });
  const screen = render(<ReferralScreen />);
  expect(await screen.findByText('Indique e ganhe não está disponível agora.')).toBeTruthy();
  expect(screen.queryByText('Verifique sua conexão e tente novamente.')).toBeNull();
});
