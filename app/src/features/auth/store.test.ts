import { useAuthStore } from './store';
import { useCoachStore } from '@features/coach/store';
import { useReferralStore } from '@features/referrals/store';

describe('useAuthStore', () => {
  const originalWindow = global.window;

  afterEach(() => {
    useAuthStore.setState({
      token: null,
      user: null,
      isAuthenticated: false,
      pendingAuth: null,
      profilePreferences: {
        goal: null,
        coachPersonality: null,
      },
      preferencesByUser: {},
    });

    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup for environments without window
      delete global.window;
    } else {
      Object.defineProperty(global, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('remove o preview do app ao limpar a sessao no web', () => {
    const replaceState = jest.fn();

    Object.defineProperty(global, 'window', {
      configurable: true,
      value: {
        location: {
          href: 'http://localhost:3000/?preview=app&foo=bar',
        },
        history: {
          replaceState,
        },
      },
    });

    useAuthStore.setState({
      token: 'tok',
      user: { id: '1', name: 'Maria', email: 'maria@test.com' },
      isAuthenticated: true,
      pendingAuth: null,
      profilePreferences: {
        goal: 'health',
        coachPersonality: 'empathetic',
      },
    });

    useAuthStore.getState().clearToken();

    expect(replaceState).toHaveBeenCalledWith({}, '', '/?foo=bar');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('persiste metas e personalidade por usuario e reidrata no proximo login', () => {
    const storage = new Map<string, string>();

    Object.defineProperty(global, 'window', {
      configurable: true,
      value: {
        location: {
          href: 'http://localhost:3000/',
        },
        history: {
          replaceState: jest.fn(),
        },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
        },
      },
    });

    useAuthStore.getState().setPendingAuth(
      'tok',
      {
        id: 'user-1',
        name: 'Maria',
        email: 'maria@test.com',
      },
      'refresh-tok',
    );
    useAuthStore.getState().setProfilePreferences({
      goal: 'health',
      coachPersonality: 'empathetic',
    });

    useAuthStore.getState().clearToken();

    useAuthStore.getState().setToken('tok-2', {
      id: 'user-1',
      name: 'Maria',
      email: 'maria@test.com',
    });

    expect(useAuthStore.getState().profilePreferences).toEqual({
      goal: 'health',
      coachPersonality: 'empathetic',
    });
  });

  it('prioriza preferencias vindas do backend quando elas estiverem no user', () => {
    const storage = new Map<string, string>([
      [
        'caloria:profile-preferences',
        JSON.stringify({
          'user-1': {
            goal: 'health',
            coachPersonality: 'empathetic',
          },
        }),
      ],
    ]);

    Object.defineProperty(global, 'window', {
      configurable: true,
      value: {
        location: {
          href: 'http://localhost:3000/',
        },
        history: {
          replaceState: jest.fn(),
        },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
        },
      },
    });

    useAuthStore.getState().setToken('tok', {
      id: 'user-1',
      name: 'Maria',
      email: 'maria@test.com',
      goal: 'gain_muscle',
      coachPersonality: 'scientific',
    });

    expect(useAuthStore.getState().profilePreferences).toEqual({
      goal: 'gain_muscle',
      coachPersonality: 'scientific',
    });
  });
});

describe('preferências por usuário sem localStorage (RN puro — L1)', () => {
  const originalWindow = global.window;
  const userA = { id: 'user-a', name: 'A', email: 'a@a.com' };
  const userB = { id: 'user-b', name: 'B', email: 'b@b.com' };

  beforeEach(() => {
    // No React Native não existe window/localStorage: é aqui que as
    // preferências sumiam a cada restart do app.
    // @ts-expect-error simula o ambiente nativo
    delete global.window;
    useAuthStore.setState({
      token: null,
      user: null,
      isAuthenticated: false,
      pendingAuth: null,
      profilePreferences: { goal: null, coachPersonality: null },
      preferencesByUser: {},
    });
  });

  afterEach(() => {
    if (originalWindow !== undefined) {
      Object.defineProperty(global, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('prefs sobrevivem a logout + novo login do mesmo usuário', () => {
    useAuthStore.getState().setToken('t', userA, 'r');
    useAuthStore.getState().setProfilePreferences({ goal: 'lose_weight' });
    useAuthStore.getState().clearToken();
    useAuthStore.getState().setToken('t2', userA, 'r2');

    expect(useAuthStore.getState().profilePreferences.goal).toBe('lose_weight');
  });

  it('prefs não vazam entre usuários', () => {
    useAuthStore.getState().setToken('t', userA, 'r');
    useAuthStore.getState().setProfilePreferences({ goal: 'gain_muscle' });
    useAuthStore.getState().clearToken();
    useAuthStore.getState().setToken('t', userB, 'r');

    expect(useAuthStore.getState().profilePreferences.goal).toBeNull();
  });

  it('logout zera a geração de dieta do coach (nada do usuário anterior sobrevive)', () => {
    useCoachStore.setState({
      activeJobId: 'j1',
      dietJob: { status: 'failed', daysCompleted: 3, totalDays: 7, slow: false, errorMessage: 'x' },
    });
    useAuthStore.getState().clearToken();
    expect(useCoachStore.getState().dietJob).toBeNull();
    expect(useCoachStore.getState().activeJobId).toBeNull();
  });
});

describe('logout e cupom de indicação', () => {
  afterEach(() => useReferralStore.setState({ code: null, retry: null }));

  it('logout apaga o cupom do link, mas mantém a nova tentativa (é da conta, só ela reenvia)', () => {
    useAuthStore.getState().setToken('t', { id: 'u1', name: 'Ana', email: 'a@e.test' }, 'r');
    useReferralStore.setState({ code: 'K7MX3P', retry: { code: 'K7MX3P', userId: 'u1' } });
    useAuthStore.getState().clearToken();
    expect(useReferralStore.getState().code).toBeNull();
    // Sessão expirada no meio do resgate não pode perder o cupom confirmado:
    // o hook só reenvia quando retry.userId é a conta logada.
    expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: 'u1' });
  });

  it('sessão do onboarding encerrada (pendingAuth) também mantém a nova tentativa', () => {
    useAuthStore.setState({ token: null, isAuthenticated: false, user: null });
    useAuthStore.getState().setPendingAuth('t', { id: 'u1', name: 'Ana', email: 'a@e.test' }, 'r');
    useReferralStore.setState({ code: 'K7MX3P', retry: { code: 'K7MX3P', userId: 'u1' } });
    useAuthStore.getState().clearToken();
    expect(useReferralStore.getState().code).toBeNull();
    expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: 'u1' });
  });

  it('sem sessão, clearToken não apaga o cupom do link de quem ainda vai se cadastrar', () => {
    useAuthStore.setState({ token: null, isAuthenticated: false, pendingAuth: null, user: null });
    useReferralStore.setState({ code: 'K7MX3P', retry: { code: 'ABC234', userId: 'u9' } });
    useAuthStore.getState().clearToken();
    expect(useReferralStore.getState().code).toBe('K7MX3P');
    expect(useReferralStore.getState().retry).toEqual({ code: 'ABC234', userId: 'u9' });
  });
});

describe('geração da sessão para operações de voz', () => {
  const user = { id: 'voice-user', name: 'Maria', email: 'maria@test.com' };
  it('refresh mantém geração, logout/login na mesma conta a troca', () => {
    useAuthStore.getState().clearToken();
    useAuthStore.getState().setToken('first', user, 'refresh');
    const generation = useAuthStore.getState().sessionGeneration;
    useAuthStore.getState().setToken('renewed', user, 'refresh-2');
    expect(useAuthStore.getState().sessionGeneration).toBe(generation);
    useAuthStore.getState().clearToken();
    useAuthStore.getState().setToken('new-login', user, 'refresh-3');
    expect(useAuthStore.getState().sessionGeneration).toBeGreaterThan(generation);
  });
});

// A4: o "Criar conta para salvar" do scanner de convidado passa pelo cadastro,
// pela confirmação de e-mail e pelo login. O scan só vive na memória do
// scanner: o onboarding (pendingAuth → setToken) não pode limpá-lo.
describe('scan do convidado durante o onboarding', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useScannerStore } = require('@features/scanner/store');
  afterEach(() => {
    useScannerStore.setState({ items: [] });
    useAuthStore.setState({ token: null, user: null, isAuthenticated: false, pendingAuth: null });
  });

  it('setPendingAuth e depois setToken mantêm os itens do scanner', () => {
    const items = [{ id: 'i1', name: 'Arroz', weightGrams: 100, confidence: 0.9 }];
    useScannerStore.setState({ items });
    const user = { id: 'u-novo', name: 'Ana', email: 'ana@x.com' };
    useAuthStore.getState().setPendingAuth('tok', user, 'ref');
    expect(useScannerStore.getState().items).toEqual(items);
    useAuthStore.getState().setToken('tok', user, 'ref');
    expect(useScannerStore.getState().items).toEqual(items);
  });
});
