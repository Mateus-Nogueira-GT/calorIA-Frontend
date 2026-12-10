import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { CreditsScreen } from './CreditsScreen';
import { useCreditsStore } from '../store';
import { useAuthStore } from '@features/auth/store';
import { creditsService, Wallet } from '@shared/services/credits.service';
import { useReferralsEnabled } from '@features/referrals/useReferralsEnabled';

const mockNavigate = jest.fn();
jest.mock('@features/referrals/useReferralsEnabled', () => ({ useReferralsEnabled: jest.fn() }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useFocusEffect: (effect: () => void) => {
    const ReactHooks = jest.requireActual('react');
    ReactHooks.useEffect(effect, [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('@shared/services/credits.service', () => ({
  ...jest.requireActual('@shared/services/credits.service'),
  creditsService: { wallet: jest.fn(), ledger: jest.fn() },
}));
jest.mock('@shared/services/purchases.service', () => ({
  ...jest.requireActual('@shared/services/purchases.service'),
  purchasesService: { packages: jest.fn().mockRejectedValue(new Error('404')) },
}));
const wallet: Wallet = {
  balance_units: 75,
  reserved_units: 15,
  available_units: 60,
  units_per_credit: 5,
  enforcement_enabled: false,
  invites_enabled: false,
  policy: { photo_units: 15, message_units: 1, welcome_units: 75, version: 'test' },
};
const ledger = creditsService.ledger as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  (useReferralsEnabled as jest.Mock).mockReturnValue(false);
  useAuthStore.setState({
    sessionGeneration: 30,
    isAuthenticated: true,
    user: { id: 'a', name: 'Ana', email: 'ana@example.test' },
  });
  useCreditsStore.getState().clear();
  (creditsService.wallet as jest.Mock).mockResolvedValue(wallet);
  ledger.mockResolvedValue({ items: [], next_cursor: null });
});
it('shows available and held separately, with enforcement status', async () => {
  const screen = render(<CreditsScreen />);
  expect(await screen.findByText('12 créditos disponíveis')).toBeTruthy();
  expect(screen.getByText(/3 em processamento/)).toBeTruthy();
  expect(screen.getByText('A cobrança por créditos ainda não está ativa.')).toBeTruthy();
});
it('wallet failure is distinct from zero balance and leaves history readable', async () => {
  (creditsService.wallet as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  ledger.mockResolvedValue({
    items: [
      {
        id: 'l1',
        units: 75,
        kind: 'welcome',
        operation_id: null,
        created_at: '2026-10-15T12:00:00Z',
      },
    ],
    next_cursor: null,
  });
  const screen = render(<CreditsScreen />);
  expect(await screen.findByText('Não foi possível consultar seu saldo.')).toBeTruthy();
  expect(screen.getByText('Créditos de boas-vindas')).toBeTruthy();
  expect(screen.queryByText('0 créditos disponíveis')).toBeNull();
});
it('changing account removes the previous ledger while requesting the new ledger', async () => {
  ledger
    .mockResolvedValueOnce({
      items: [
        {
          id: 'l1',
          units: 75,
          kind: 'welcome',
          operation_id: null,
          created_at: '2026-10-15T12:00:00Z',
        },
      ],
      next_cursor: null,
    })
    .mockReturnValue(new Promise(() => {}));
  const screen = render(<CreditsScreen />);
  await screen.findByText('Créditos de boas-vindas');
  act(() =>
    useAuthStore.setState({
      sessionGeneration: 31,
      user: { id: 'b', name: 'Bia', email: 'bia@example.test' },
    }),
  );
  expect(screen.queryByText('Créditos de boas-vindas')).toBeNull();
});

it('mostra lançamento de liberação da equipe e crédito ilimitado no lugar do saldo', async () => {
  (creditsService.wallet as jest.Mock).mockResolvedValue({
    ...wallet,
    enforcement_enabled: true,
    unlimited: true,
  });
  ledger.mockResolvedValue({
    items: [
      {
        id: 'g1',
        units: 50,
        kind: 'grant',
        operation_id: null,
        created_at: '2026-10-15T12:00:00Z',
      },
    ],
    next_cursor: null,
  });
  const screen = render(<CreditsScreen />);
  expect(await screen.findByText('Créditos ilimitados')).toBeTruthy();
  expect(screen.getByText('Créditos liberados pela equipe')).toBeTruthy();
  expect(screen.queryByText(/créditos disponíveis/)).toBeNull();
  expect(screen.queryByText(/Foto: 3 créditos/)).toBeNull();
});

it('mostra Comprar créditos só quando há pacotes à venda', async () => {
  const { purchasesService } = jest.requireMock('@shared/services/purchases.service');
  purchasesService.packages.mockResolvedValueOnce([
    { code: 'pacote-10', name: '10 créditos', credits: 10, price_cents: 6000 },
  ]);
  const screen = render(<CreditsScreen />);
  expect(await screen.findByText('Comprar créditos')).toBeTruthy();
});
it('recarga desligada: sem botão de compra', async () => {
  const screen = render(<CreditsScreen />);
  await screen.findByText('12 créditos disponíveis');
  expect(screen.queryByText('Comprar créditos')).toBeNull();
});

it('Indique e ganhe só aparece com a função ligada e leva à tela', async () => {
  const off = render(<CreditsScreen />);
  await off.findByText('12 créditos disponíveis');
  expect(off.queryByText('Indique e ganhe')).toBeNull();
  off.unmount();
  (useReferralsEnabled as jest.Mock).mockReturnValue(true);
  const on = render(<CreditsScreen />);
  fireEvent.press(await on.findByText('Indique e ganhe'));
  expect(mockNavigate).toHaveBeenCalledWith('Referral');
});
it('rotula lançamentos de cupom e de indicação', async () => {
  ledger.mockResolvedValue({
    items: [
      { id: 'r1', units: 15, kind: 'referral_bonus', operation_id: null, created_at: '2026-12-01T12:00:00Z' },
      { id: 'r2', units: 15, kind: 'referral_reward', operation_id: null, created_at: '2026-12-02T12:00:00Z' },
    ],
    next_cursor: null,
  });
  const screen = render(<CreditsScreen />);
  expect(await screen.findByText('Cupom de indicação')).toBeTruthy();
  expect(screen.getByText('Indicação de amigo')).toBeTruthy();
});
