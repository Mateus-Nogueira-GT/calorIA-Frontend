#!/usr/bin/env node
/**
 * Gera o app/.env (e, no Android, copia o secret GOOGLE_SERVICES_JSON para
 * android/app/google-services.json) durante o build do EAS.
 *
 * O `.env` e o `google-services.json` são gitignored e por isso NÃO são
 * enviados para os servidores do EAS. Sem o `.env`, o `react-native-dotenv`
 * resolve `@env` como undefined e `resolveBaseUrl` lança na inicialização;
 * sem o `google-services.json`, o FCM não inicializa no Android.
 *
 * Roda apenas no EAS (hook `eas-build-pre-install`). Localmente não faz nada:
 * os arquivos do desenvolvedor são a fonte de verdade e nunca são sobrescritos.
 */
const fs = require('node:fs');
const path = require('node:path');

const ENV_KEYS = ['API_BASE_URL', 'API_TIMEOUT', 'APP_WEB_URL', 'GOOGLE_WEB_CLIENT_ID'];

function copyGoogleServicesFromEnv({
  appRoot = path.join(__dirname, '..'),
  env = process.env,
} = {}) {
  if (!env.EAS_BUILD || env.EAS_BUILD_PLATFORM !== 'android') {
    return false;
  }

  const secretPath = env.GOOGLE_SERVICES_JSON;
  if (!secretPath) {
    console.warn(
      '[eas-write-env] GOOGLE_SERVICES_JSON ausente no EAS — build Android sairá sem FCM.',
    );
    return false;
  }

  if (!fs.existsSync(secretPath)) {
    console.error(`[eas-write-env] GOOGLE_SERVICES_JSON aponta para arquivo inexistente: ${secretPath}`);
    process.exit(1);
  }

  const target = path.join(appRoot, 'android', 'app', 'google-services.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(secretPath, target);
  console.log('[eas-write-env] android/app/google-services.json copiado do secret do EAS.');
  return true;
}

function main() {
  if (!process.env.EAS_BUILD) {
    console.log('[eas-write-env] fora do EAS — nada a fazer.');
    return;
  }

  copyGoogleServicesFromEnv();

  const target = path.join(__dirname, '..', '.env');
  if (fs.existsSync(target)) {
    console.log('[eas-write-env] .env já existe no workspace — preservado.');
    return;
  }

  const missing = [];
  const lines = [];
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    // GOOGLE_WEB_CLIENT_ID é opcional (login social ainda não instalado).
    if (value == null || value === '') {
      if (key !== 'GOOGLE_WEB_CLIENT_ID') missing.push(key);
      continue;
    }
    lines.push(`${key}=${value}`);
  }

  if (missing.length > 0) {
    // Falhar aqui é melhor do que gerar um .ipa que crasha ao abrir.
    console.error(
      `[eas-write-env] variáveis ausentes no ambiente do EAS: ${missing.join(', ')}.\n` +
        'Defina-as em Environment Variables no painel do EAS (ou via `eas env:create`).',
    );
    process.exit(1);
  }

  fs.writeFileSync(target, `${lines.join('\n')}\n`, 'utf8');
  console.log(`[eas-write-env] .env gerado com: ${lines.map((l) => l.split('=')[0]).join(', ')}`);
}

if (require.main === module) {
  main();
}

module.exports = { copyGoogleServicesFromEnv, main };
