import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ProfileNotificationsScreen } from './ProfileNotificationsScreen';
import { useAuthStore } from '@features/auth/store';
import { profileService } from '@shared/services/profile.service';

jest.mock('@shared/services/profile.service', () => ({
  profileService: {
    getMe: jest.fn(),
    patchMe: jest.fn(),
  },
}));

const fixturesDir = path.resolve(
  __dirname,
  '../../../../../docs/superpowers/specs/fixtures/push-contract',
);
const profileResponseFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'profile.response.json'), 'utf8'),
);
const profilePatchFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'profile.patch.json'), 'utf8'),
) as { valid: Array<Record<string, unknown>> };

const navigation = { goBack: jest.fn(), navigate: jest.fn() } as never;
const globalWithExpo = globalThis as unknown as {
  expo?: { modules?: Record<string, unknown> };
};

beforeEach(() => {
  jest.clearAllMocks();
  delete globalWithExpo.expo;
  useAuthStore.setState({
    token: 'tok',
    user: { id: profileResponseFixture.id, name: profileResponseFixture.full_name, email: 'ana@x.com' },
    isAuthenticated: true,
    sessionGeneration: 1,
  });
  (profileService.getMe as jest.Mock).mockResolvedValue(profileResponseFixture);
  (profileService.patchMe as jest.Mock).mockImplementation(async (patch: Record<string, unknown>) => ({
    ...profileResponseFixture,
    ...patch,
  }));
});

afterEach(() => {
  delete globalWithExpo.expo;
});

describe('ProfileNotificationsScreen (B1)', () => {
  it('hidrata os toggles com os campos de profile.response.json', async () => {
    const { findByTestId } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const remindersSwitch = await findByTestId('push-reminders-switch');
    const showNumbersSwitch = await findByTestId('push-show-numbers-switch');

    await waitFor(() => {
      expect(remindersSwitch.props.value).toBe(profileResponseFixture.push_reminders_enabled);
      expect(showNumbersSwitch.props.value).toBe(profileResponseFixture.push_show_numbers);
    });
  });

  it('salva o toggle "Lembretes" via PATCH /users/me conforme o fixture', async () => {
    const { findByTestId } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const remindersSwitch = await findByTestId('push-reminders-switch');
    await waitFor(() => expect(remindersSwitch.props.value).toBe(true));

    fireEvent(remindersSwitch, 'valueChange', false);

    await waitFor(() => {
      expect(profileService.patchMe).toHaveBeenCalledWith(profilePatchFixture.valid[2]);
    });
    expect(remindersSwitch.props.value).toBe(false);
  });

  it('salva o toggle "Mostrar números nos lembretes" via PATCH /users/me conforme o fixture', async () => {
    const { findByTestId } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const showNumbersSwitch = await findByTestId('push-show-numbers-switch');
    await waitFor(() => expect(showNumbersSwitch.props.value).toBe(false));

    fireEvent(showNumbersSwitch, 'valueChange', true);

    await waitFor(() => {
      expect(profileService.patchMe).toHaveBeenCalledWith(profilePatchFixture.valid[3]);
    });
    expect(showNumbersSwitch.props.value).toBe(true);
  });

  it('reverte o toggle e mostra erro se PATCH /users/me falhar', async () => {
    (profileService.patchMe as jest.Mock).mockRejectedValueOnce(new Error('500'));
    const { findByTestId, findByRole } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const showNumbersSwitch = await findByTestId('push-show-numbers-switch');
    await waitFor(() => expect(showNumbersSwitch.props.value).toBe(false));

    fireEvent(showNumbersSwitch, 'valueChange', true);

    expect(await findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(showNumbersSwitch.props.value).toBe(false));
  });

  it('sem o módulo nativo no binário, mostra "Disponível na próxima versão do app" em tempo de execução', async () => {
    const { findByTestId } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const status = await findByTestId('notifications-permission-status');
    await waitFor(() => {
      expect(status.props.children).toBe('Disponível na próxima versão do app');
    });
  });

  it('com o módulo nativo disponível em tempo de execução, consulta a permissão sem pedir ao sistema', async () => {
    const getPermissionsAsync = jest.fn().mockResolvedValue({ status: 'granted', granted: true });
    const requestPermissionsAsync = jest.fn();
    globalWithExpo.expo = {
      modules: {
        ExpoNotificationPermissionsModule: { getPermissionsAsync, requestPermissionsAsync },
        ExpoPushTokenManager: { getDevicePushTokenAsync: jest.fn() },
      },
    };

    const { findByTestId, queryByText } = render(
      <ProfileNotificationsScreen navigation={navigation} route={{} as never} />,
    );

    const status = await findByTestId('notifications-permission-status');
    await waitFor(() => {
      expect(status.props.children).toBe('Permitidas neste aparelho');
    });
    expect(queryByText('Disponível na próxima versão do app')).toBeNull();
    expect(getPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(requestPermissionsAsync).not.toHaveBeenCalled();
  });
});
