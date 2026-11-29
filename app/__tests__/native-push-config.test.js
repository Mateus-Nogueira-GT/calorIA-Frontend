import { describe, it, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const contractFixtures = path.resolve(
  root,
  '../docs/superpowers/specs/fixtures/push-contract',
);
const payloadsFixture = JSON.parse(
  fs.readFileSync(path.join(contractFixtures, 'notification-payloads.json'), 'utf8'),
);

describe('push nativo (B2)', () => {
  it('expo-notifications está instalado nas dependências do app', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.dependencies['expo-notifications']).toBeDefined();
  });

  it('iOS declara o entitlement aps-environment', () => {
    const entitlements = read('ios/calorIA/calorIA.entitlements');
    expect(entitlements).toMatch(
      /<key>aps-environment<\/key>\s*<string>(production|development)<\/string>/,
    );
  });

  it('Android declara a permissão POST_NOTIFICATIONS e o canal padrão do contrato', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>',
    );
    expect(manifest).toContain(
      `android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="${payloadsFixture.android_channel_id}"`,
    );
  });

  it('Android cria o canal lembretes na inicialização do app', () => {
    const mainApp = read('android/app/src/main/java/com/caloria/MainApplication.kt');
    expect(mainApp).toContain(`"${payloadsFixture.android_channel_id}"`);
    expect(mainApp).toContain('NotificationChannel');
  });

  it('google-services.json fica fora do repositório e entra via secret do EAS no Gradle', () => {
    expect(fs.existsSync(path.join(root, 'android/app/google-services.json'))).toBe(false);
    expect(read('.gitignore')).toContain('android/app/google-services.json');
    expect(read('android/build.gradle')).toContain('com.google.gms:google-services');
    const appGradle = read('android/app/build.gradle');
    expect(appGradle).toContain('google-services.json');
    expect(appGradle).toContain('com.google.gms.google-services');
  });
});
