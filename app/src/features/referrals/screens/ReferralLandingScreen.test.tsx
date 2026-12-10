import React from 'react';
import { Linking, Platform } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { ReferralLandingScreen } from './ReferralLandingScreen';
import { APP_STORE_URL, PLAY_STORE_URL } from '@shared/constants/stores';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));

const writeText = jest.fn();
let original: string;
beforeEach(() => {
  jest.clearAllMocks();
  original = Platform.OS;
  Platform.OS = 'web';
  Object.defineProperty(global, 'navigator', { value: { clipboard: { writeText } }, configurable: true });
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
});
afterEach(() => {
  Platform.OS = original as never;
  jest.restoreAllMocks();
});

it('mostra cupom, instrução, lojas e continuar', () => {
  const onContinue = jest.fn();
  const screen = render(<ReferralLandingScreen code="K7M2QX" onContinue={onContinue} />);
  expect(screen.getByText('Seu cupom: K7M2QX')).toBeTruthy();
  expect(screen.getByLabelText('Seu cupom K 7 M 2 Q X')).toBeTruthy();
  expect(
    screen.getByText('Baixe o CalorIA e digite o cupom no fim do cadastro para ganhar 15 créditos.'),
  ).toBeTruthy();
  expect(screen.getByText('Copiar cupom')).toBeTruthy();
  fireEvent.press(screen.getByText('Baixar na App Store'));
  expect(Linking.openURL).toHaveBeenCalledWith(APP_STORE_URL);
  fireEvent.press(screen.getByText('Baixar no Google Play'));
  expect(Linking.openURL).toHaveBeenCalledWith(PLAY_STORE_URL);
  fireEvent.press(screen.getByText('Continuar no navegador'));
  expect(onContinue).toHaveBeenCalled();
});

it('Copiar cupom copia o código e avisa', async () => {
  writeText.mockResolvedValue(undefined);
  const screen = render(<ReferralLandingScreen code="K7M2QX" onContinue={jest.fn()} />);
  fireEvent.press(screen.getByText('Copiar cupom'));
  expect(await screen.findByText('Cupom copiado.')).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith('K7M2QX');
});

it('se copiar falhar, orienta a selecionar', async () => {
  writeText.mockRejectedValue(new Error('denied'));
  const screen = render(<ReferralLandingScreen code="K7M2QX" onContinue={jest.fn()} />);
  fireEvent.press(screen.getByText('Copiar cupom'));
  expect(await screen.findByText('Selecione o cupom acima para copiá-lo.')).toBeTruthy();
});

it('sem clipboard não oferece copiar', () => {
  Object.defineProperty(global, 'navigator', { value: {}, configurable: true });
  const screen = render(<ReferralLandingScreen code="K7M2QX" onContinue={jest.fn()} />);
  expect(screen.queryByText('Copiar cupom')).toBeNull();
});
