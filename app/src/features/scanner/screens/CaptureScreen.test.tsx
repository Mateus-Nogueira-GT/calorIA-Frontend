import React from 'react';
import { Platform } from 'react-native';
import { render } from '@testing-library/react-native';
import { CAPTURE_TIP, CaptureScreen } from './CaptureScreen';

jest.mock('../components/ScannerViewfinder', () => ({ ScannerViewfinder: () => null }));
jest.mock('@shared/services/image-picker.service', () => ({ pickImage: jest.fn() }));

const original = Platform.OS;
afterEach(() => {
  Platform.OS = original;
});

it.each(['ios', 'web'] as const)('mostra a dica de captura abaixo do título (%s)', (os) => {
  Platform.OS = os;
  const screen = render(<CaptureScreen navigation={{ navigate: jest.fn() } as never} route={{} as never} />);
  expect(screen.getByText('Fotografe seu prato')).toBeTruthy();
  expect(screen.getByText(CAPTURE_TIP)).toBeTruthy();
  expect(CAPTURE_TIP).toBe(
    'De cima, com o prato inteiro e um talher ao lado: assim a estimativa de peso fica melhor.',
  );
});
