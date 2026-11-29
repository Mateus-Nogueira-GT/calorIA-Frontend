import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ProfileGoalsScreen } from './ProfileGoalsScreen';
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
) as {
  valid: Array<Record<string, unknown>>;
  invalid: Array<Record<string, unknown>>;
};

const navigation = { goBack: jest.fn(), navigate: jest.fn() } as never;

beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({
    token: 'tok',
    user: { id: profileResponseFixture.id, name: profileResponseFixture.full_name, email: 'ana@x.com' },
    isAuthenticated: true,
    sessionGeneration: 1,
    profilePreferences: { goal: 'lose_weight', coachPersonality: null },
  });
  (profileService.getMe as jest.Mock).mockResolvedValue(profileResponseFixture);
  (profileService.patchMe as jest.Mock).mockImplementation(async (patch: Record<string, unknown>) => ({
    ...profileResponseFixture,
    ...patch,
  }));
});

describe('ProfileGoalsScreen — Meta de peso (B1)', () => {
  it('hidrata a meta de peso vinda de GET /users/me com vírgula decimal', async () => {
    const { findByTestId } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    await waitFor(() => {
      expect(input.props.value).toBe('68,5');
    });
  });

  it('aceita vírgula decimal e envia PATCH /users/me no formato do contrato', async () => {
    (profileService.getMe as jest.Mock).mockResolvedValueOnce({
      ...profileResponseFixture,
      target_weight_kg: null,
    });
    const { findByTestId, findByText } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    fireEvent.changeText(input, '68,5');
    fireEvent.press(await findByTestId('save-target-weight-btn'));

    await waitFor(() => {
      expect(profileService.patchMe).toHaveBeenCalledWith(profilePatchFixture.valid[0]);
    });
    expect(await findByText(/Meta de peso salva/i)).toBeTruthy();
  });

  it('permite limpar a meta de peso enviando target_weight_kg: null', async () => {
    const { findByTestId } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    await waitFor(() => expect(input.props.value).toBe('68,5'));

    fireEvent.changeText(input, '');
    fireEvent.press(await findByTestId('save-target-weight-btn'));

    await waitFor(() => {
      expect(profileService.patchMe).toHaveBeenCalledWith(profilePatchFixture.valid[1]);
    });
  });

  it.each(
    profilePatchFixture.invalid
      .filter((item): item is { target_weight_kg: number } => typeof item.target_weight_kg === 'number')
      .map((item) => [String(item.target_weight_kg).replace('.', ','), item.target_weight_kg]),
  )('rejeita meta fora do intervalo 20–400 (%s kg) sem chamar a API', async (formatted) => {
    const { findByTestId, findByRole } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    await waitFor(() => expect(input.props.value).toBe('68,5'));

    fireEvent.changeText(input, formatted);
    fireEvent.press(await findByTestId('save-target-weight-btn'));

    const alert = await findByRole('alert');
    expect(alert.props.children).toMatch(/20.*400/);
    expect(profileService.patchMe).not.toHaveBeenCalled();
  });

  it('aceita os limites exatos 20 e 400 kg', async () => {
    const { findByTestId } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    await waitFor(() => expect(input.props.value).toBe('68,5'));

    fireEvent.changeText(input, '20');
    fireEvent.press(await findByTestId('save-target-weight-btn'));
    await waitFor(() => expect(profileService.patchMe).toHaveBeenCalledWith({ target_weight_kg: 20 }));

    fireEvent.changeText(input, '400');
    fireEvent.press(await findByTestId('save-target-weight-btn'));
    await waitFor(() => expect(profileService.patchMe).toHaveBeenCalledWith({ target_weight_kg: 400 }));
  });

  it('exibe erro quando o PATCH falha', async () => {
    (profileService.patchMe as jest.Mock).mockRejectedValueOnce(new Error('network'));
    const { findByTestId, findByRole } = render(
      <ProfileGoalsScreen navigation={navigation} route={{} as never} />,
    );

    const input = await findByTestId('target-weight-input');
    await waitFor(() => expect(input.props.value).toBe('68,5'));

    fireEvent.changeText(input, '70,2');
    fireEvent.press(await findByTestId('save-target-weight-btn'));

    expect(await findByRole('alert')).toBeTruthy();
  });
});
