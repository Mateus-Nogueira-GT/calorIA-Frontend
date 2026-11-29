import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyGoogleServicesFromEnv } from './eas-write-env';

describe('eas-write-env — GOOGLE_SERVICES_JSON (B2)', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'caloria-eas-env-'));
    fs.mkdirSync(path.join(tmpDir, 'android', 'app'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('copia o arquivo do secret GOOGLE_SERVICES_JSON para android/app/google-services.json', () => {
    const secretFile = path.join(tmpDir, 'secret-google-services.json');
    const content = JSON.stringify({ project_info: { project_id: 'caloria-test' } });
    fs.writeFileSync(secretFile, content, 'utf8');

    const copied = copyGoogleServicesFromEnv({
      appRoot: tmpDir,
      env: { EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'android', GOOGLE_SERVICES_JSON: secretFile },
    });

    expect(copied).toBe(true);
    const target = path.join(tmpDir, 'android', 'app', 'google-services.json');
    expect(fs.readFileSync(target, 'utf8')).toBe(content);
  });

  it('não faz nada no iOS nem quando GOOGLE_SERVICES_JSON não está definido', () => {
    const target = path.join(tmpDir, 'android', 'app', 'google-services.json');

    expect(
      copyGoogleServicesFromEnv({
        appRoot: tmpDir,
        env: { EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'ios', GOOGLE_SERVICES_JSON: '/tmp/x' },
      }),
    ).toBe(false);
    expect(
      copyGoogleServicesFromEnv({
        appRoot: tmpDir,
        env: { EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'android' },
      }),
    ).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });
});
