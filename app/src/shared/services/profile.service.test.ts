import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

jest.mock('./api', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn(), put: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require('./api').default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { profileService } = require('./profile.service');

const fixturesDir = path.resolve(
  __dirname,
  '../../../../docs/superpowers/specs/fixtures/push-contract',
);
const profilePatchFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'profile.patch.json'), 'utf8'),
) as { valid: Array<Record<string, unknown>>; invalid: Array<Record<string, unknown>> };
const profileResponseFixture = JSON.parse(
  fs.readFileSync(path.join(fixturesDir, 'profile.response.json'), 'utf8'),
) as Record<string, unknown>;

describe('profileService.uploadAvatar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  /**
   * R2: o avatar e o scanner mandam O MESMO payload (pickImage: base64, 1024px,
   * q0.8). O scanner já tinha subido para 75s; o avatar ficou nos 10s do
   * API_TIMEOUT e estourava no aparelho — e o avatar ainda faz mais trabalho de
   * servidor por request (Storage + getPublicUrl + UPDATE + list + remove).
   */
  it('usa timeout ampliado, igual ao do scanner', async () => {
    api.post.mockResolvedValue({ data: { avatar_url: 'https://x/y.jpg' } });

    await profileService.uploadAvatar('data:image/jpeg;base64,AAA');

    const [url, body, config] = api.post.mock.calls[0];
    expect(url).toBe('/users/me/avatar');
    expect(body).toEqual({ image: 'data:image/jpeg;base64,AAA' });
    expect(config?.timeout).toBe(75000);
  });
});

describe('profileService.deleteAccount', () => {
  /**
   * A3 do pente fino: a exclusão apaga Storage, Asaas e auth.users no mesmo
   * request. Nos 10s do API_TIMEOUT o app via erro, o usuário tentava de novo
   * e a conta já não existia.
   */
  it('usa timeout de pelo menos 60s', async () => {
    api.delete.mockResolvedValue({ data: undefined });

    await profileService.deleteAccount();

    const [url, config] = api.delete.mock.calls[0];
    expect(url).toBe('/users/me');
    expect(config?.timeout).toBeGreaterThanOrEqual(60000);
  });
});

describe('profileService.patchMe (contrato push)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(profilePatchFixture.valid)(
    'envia PATCH /users/me para o payload do fixture %o e devolve o perfil',
    async (payload) => {
      api.patch.mockResolvedValueOnce({ data: { ...profileResponseFixture, ...payload } });

      const result = await profileService.patchMe(payload);

      expect(api.patch).toHaveBeenCalledWith('/users/me', payload);
      expect(result).toEqual({ ...profileResponseFixture, ...payload });
    },
  );
});
