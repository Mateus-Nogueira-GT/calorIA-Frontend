import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { PushPermissionSheet } from './PushPermissionSheet';
import { pushService, usePushPromptStore } from '@shared/services/push.service';

jest.mock('@shared/services/push.service', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { create } = require('zustand');
  const store = create(() => ({ visible: false }));
  return {
    usePushPromptStore: store,
    pushService: {
      acceptPermissionPrompt: jest.fn().mockResolvedValue(true),
      dismissPermissionPrompt: jest.fn(() => store.setState({ visible: false })),
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  usePushPromptStore.setState({ visible: false });
});

describe('PushPermissionSheet (B3)', () => {
  it('não renderiza nada quando está oculta', () => {
    const { queryByText } = render(<PushPermissionSheet />);
    expect(queryByText(/Quer que o CalorIA te lembre/i)).toBeNull();
  });

  it('exibe a pergunta da spec e aciona "Sim" / "Agora não"', () => {
    usePushPromptStore.setState({ visible: true });
    const { getByText, getByTestId } = render(<PushPermissionSheet />);

    expect(getByText('Quer que o CalorIA te lembre na hora das refeições?')).toBeTruthy();

    fireEvent.press(getByTestId('push-prompt-accept-btn'));
    expect(pushService.acceptPermissionPrompt).toHaveBeenCalledTimes(1);

    fireEvent.press(getByTestId('push-prompt-dismiss-btn'));
    expect(pushService.dismissPermissionPrompt).toHaveBeenCalledTimes(1);
  });
});
