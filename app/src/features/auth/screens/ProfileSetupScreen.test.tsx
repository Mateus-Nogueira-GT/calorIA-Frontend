import React from 'react';
import { Alert, FlatList } from 'react-native';
import { render, renderHook, fireEvent, waitFor, act } from '@testing-library/react-native';
import { OnboardingOptionCard } from '../components/OnboardingOptionCard';
import { findInvalidStep, matchOption, ProfileSetupScreen, validateStep } from './ProfileSetupScreen';
import { useReferralStore } from '@features/referrals/store';
import { resetReferralsEnabledCache, useReferralsEnabled } from '@features/referrals/useReferralsEnabled';

const mockProfileSetup = jest.fn().mockResolvedValue({ success: true });
const mockSetToken = jest.fn();
const mockSetProfilePreferences = jest.fn();
const mockSetProfileComplete = jest.fn();
const pendingAuth = {
  token: 'tok',
  refreshToken: 'refresh-tok',
  user: { id: '1', name: 'João', email: 'j@t.com' },
};

jest.mock('@shared/services/auth.service', () => ({
  authService: { profileSetup: (...args: unknown[]) => mockProfileSetup(...args) },
}));
const mockReferralConfig = jest.fn();
const mockReferralCheck = jest.fn();
const mockReferralRedeem = jest.fn();
// Só o service é falso: normalizeReferralCode e referralErrorMessage são os reais.
jest.mock('@shared/services/api', () => ({ __esModule: true, default: {} }));
jest.mock('@shared/services/referrals.service', () => ({
  ...jest.requireActual('@shared/services/referrals.service'),
  referralsService: {
    fetchConfig: (...args: unknown[]) => mockReferralConfig(...args),
    check: (...args: unknown[]) => mockReferralCheck(...args),
    redeem: (...args: unknown[]) => mockReferralRedeem(...args),
  },
}));
/**
 * React 19 não avisa de setState depois de desmontar. Para ver se a tela ainda
 * mexe no estado depois do reset da navegação, o useState pode ser embrulhado
 * por teste (null = o real, sem custo para os outros testes).
 */
let mockUseStateWrap: ((initial: unknown) => unknown) | null = null;
jest.mock('react', () => {
  const actual = jest.requireActual('react');
  return {
    ...actual,
    useState: (initial: unknown) =>
      mockUseStateWrap ? mockUseStateWrap(initial) : actual.useState(initial),
  };
});
const mockShowAlert = jest.fn();
const mockNavigation = { reset: jest.fn(), navigate: jest.fn() };
jest.mock('@shared/utils/show-alert', () => ({
  showAlert: (...args: unknown[]) => mockShowAlert(...args),
}));
/**
 * Sessão falsa, lida pelo seletor E por getState(): os testes trocam
 * pendingAuth/token/user no meio do envio (refresh ou fim de sessão).
 */
const mockAuthState: Record<string, unknown> = {};
function resetMockAuthState() {
  for (const key of Object.keys(mockAuthState)) delete mockAuthState[key];
  Object.assign(mockAuthState, {
    setToken: mockSetToken,
    setProfilePreferences: mockSetProfilePreferences,
    setProfileComplete: mockSetProfileComplete,
    pendingAuth,
    token: null,
    user: null,
  });
}
resetMockAuthState();
jest.mock('@features/auth/store', () => {
  const useAuthStore = (sel: (s: Record<string, unknown>) => unknown) => sel(mockAuthState);
  useAuthStore.getState = () => mockAuthState;
  return { useAuthStore };
});

/** Percorre os 10 passos do onboarding até disparar o envio do perfil. */
async function completeOnboarding(
  utils: ReturnType<typeof render>,
  {
    height = '180',
    weight = '80',
    sex = 'Masculino',
    age = '30',
    activity = 'Leve',
    bodyTypeQuiz,
    typedSex,
    total = 10,
  }: {
    height?: string;
    weight?: string;
    sex?: string;
    age?: string;
    activity?: string;
    /** Respostas do "Ajude-me a descobrir"; sem elas, escolhe o biotipo direto. */
    bodyTypeQuiz?: string[];
    /** Digita o sexo no campo de texto em vez de tocar na opção. */
    typedSex?: string;
    /** 11 com o passo do cupom ligado. */
    total?: number;
  } = {},
) {
  const { getByPlaceholderText, getByTestId, getByText, findByText } = utils;
  // Espera pelo contador e não pela pergunta: no teste o FlatList só
  // renderiza as primeiras bolhas, e com 10 passos as últimas ficam de fora.
  const answer = async (value: string, nextStep: number) => {
    fireEvent.changeText(getByPlaceholderText('Digite aqui...'), value);
    fireEvent.press(getByTestId('send-btn'));
    await findByText(`${nextStep} / ${total}`);
  };
  const choose = async (title: string, nextStep: number) => {
    fireEvent.press(getByText(title));
    await findByText(`${nextStep} / ${total}`);
  };

  await answer('João', 2);
  expect(getByText(/qual é o seu sexo/i)).toBeTruthy();
  if (typedSex) await answer(typedSex, 3);
  else await choose(sex, 3);
  await answer(age, 4);
  if (bodyTypeQuiz) {
    fireEvent.press(getByText('Ajude-me a descobrir'));
    for (const option of bodyTypeQuiz) {
      fireEvent.press(await findByText(option));
    }
    await findByText(`5 / ${total}`);
  } else {
    await choose('Magro / Acelerado (Ectomorfo)', 5);
  }
  await answer(height, 6);
  await answer(weight, 7);
  await choose(activity, 8);
  await choose('Perder peso', 9);
  await choose('Motivador', 10);
  fireEvent.press(getByText('Neutro'));
}

/**
 * Última fala do Coach, lida dos dados do FlatList: no teste ele só renderiza
 * as primeiras bolhas, e a repergunta da altura já fica além delas.
 */
function lastCoachMessage(utils: ReturnType<typeof render>): string {
  const data = utils.UNSAFE_getByType(FlatList).props.data as { role: string; text: string }[];
  return data.filter((m) => m.role === 'coach').at(-1)!.text;
}

/** Leva até a pergunta da altura (passo 5 de 10). */
async function goToHeight(utils: ReturnType<typeof render>) {
  const { getByPlaceholderText, getByTestId, getByText, findByText } = utils;
  fireEvent.changeText(getByPlaceholderText('Digite aqui...'), 'João');
  fireEvent.press(getByTestId('send-btn'));
  await findByText(/qual é o seu sexo/i);
  fireEvent.press(getByText('Masculino'));
  await findByText(/quantos anos você tem/i);
  fireEvent.changeText(getByPlaceholderText('Digite aqui...'), '30');
  fireEvent.press(getByTestId('send-btn'));
  await findByText(/qual é o seu biotipo/i);
  fireEvent.press(getByText('Magro / Acelerado (Ectomorfo)'));
  await findByText(/qual é a sua altura/i);
}

/** Leva até a pergunta do biotipo (passo 4 de 10). */
async function goToBodyType(utils: ReturnType<typeof render>) {
  const { getByPlaceholderText, getByTestId, getByText, findByText } = utils;
  fireEvent.changeText(getByPlaceholderText('Digite aqui...'), 'João');
  fireEvent.press(getByTestId('send-btn'));
  await findByText(/qual é o seu sexo/i);
  fireEvent.press(getByText('Masculino'));
  await findByText(/quantos anos você tem/i);
  fireEvent.changeText(getByPlaceholderText('Digite aqui...'), '30');
  fireEvent.press(getByTestId('send-btn'));
  await findByText(/qual é o seu biotipo/i);
}

/** Mensagens da conversa, lidas dos dados do FlatList (nem todas renderizam no teste). */
function chatData(utils: ReturnType<typeof render>) {
  return utils.UNSAFE_getByType(FlatList).props.data as { id: string; role: string; text: string }[];
}

describe('ProfileSetupScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMockAuthState();
    mockProfileSetup.mockResolvedValue({ success: true });
    mockReferralConfig.mockResolvedValue({ enabled: false, rewardCredits: 15 });
    mockReferralCheck.mockImplementation(async (code: string) => ({ valid: true, code }));
    mockReferralRedeem.mockResolvedValue({ granted: true });
    useReferralStore.setState({ code: null, retry: null });
    resetReferralsEnabledCache();
  });

  it('exibe a primeira pergunta do coach ao montar', () => {
    const { getByText } = render(
      <ProfileSetupScreen navigation={{} as never} route={{} as never} />,
    );
    expect(getByText(/como você gostaria de ser chamado/i)).toBeTruthy();
  });

  it('exibe o progress bar iniciando em 1/10', () => {
    const { getByText } = render(
      <ProfileSetupScreen navigation={{} as never} route={{} as never} />,
    );
    expect(getByText('1 / 10')).toBeTruthy();
  });

  it('avança para a segunda pergunta após responder a primeira via input', async () => {
    const { getByPlaceholderText, getByTestId, getByText } = render(
      <ProfileSetupScreen navigation={{} as never} route={{} as never} />,
    );
    const input = getByPlaceholderText('Digite aqui...');
    fireEvent.changeText(input, 'João');
    fireEvent.press(getByTestId('send-btn'));
    await waitFor(() => expect(getByText('2 / 10')).toBeTruthy());
  });

  it('só autentica DEPOIS de o perfil ser salvo', async () => {
    const order: string[] = [];
    mockProfileSetup.mockImplementation(async () => {
      order.push('profileSetup');
      return { success: true };
    });
    mockSetToken.mockImplementation(() => order.push('setToken'));

    await completeOnboarding(
      render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
    );

    await waitFor(() => expect(mockSetToken).toHaveBeenCalled());
    expect(order).toEqual(['profileSetup', 'setToken']);
  });

  /**
   * R1: o campo de texto do onboarding é um TextInput genérico, sem máscara e
   * sem validação. Um brasileiro digita a altura como "1,80"; `Number("1,80")`
   * é NaN e o JSON.stringify manda `null` ao backend, que rejeita
   * (`z.number().optional()` aceita undefined, não null). O usuário tomava
   * "Não foi possível salvar seu perfil" sem nenhuma pista do motivo, e
   * repetia o mesmo erro para sempre.
   */
  describe('R1 — validação de altura e peso', () => {
    it('aceita vírgula decimal e metros: "1,80" vira 180 cm', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { height: '1,80', weight: '80,5' },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      const payload = mockProfileSetup.mock.calls[0]![0] as {
        heightCm: number;
        weightKg: number;
      };
      expect(payload.heightCm).toBe(180);
      expect(payload.weightKg).toBe(80.5);
    });

    it('aceita unidade junto do número: "180 cm" e "80 kg"', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { height: '180 cm', weight: '80 kg' },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      const payload = mockProfileSetup.mock.calls[0]![0] as {
        heightCm: number;
        weightKg: number;
      };
      expect(payload.heightCm).toBe(180);
      expect(payload.weightKg).toBe(80);
    });

    it('nunca envia NaN nem null, aconteça o que acontecer', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { height: '1,80', weight: '80,5' },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      const payload = mockProfileSetup.mock.calls[0]![0] as Record<string, unknown>;
      // JSON.stringify transforma NaN em null: é assim que o backend recebia.
      expect(JSON.parse(JSON.stringify(payload))).toEqual(payload);
      for (const [key, value] of Object.entries(payload)) {
        expect(`${key}=${String(value)}`).not.toContain('NaN');
        expect(value).not.toBeNull();
      }
    });

    it('resposta não numérica não avança o passo — o Coach repergunta', async () => {
      const utils = render(
        <ProfileSetupScreen navigation={{} as never} route={{} as never} />,
      );
      const { getByPlaceholderText, getByTestId, getByText } = utils;
      await goToHeight(utils);

      fireEvent.changeText(getByPlaceholderText('Digite aqui...'), 'um metro e oitenta');
      fireEvent.press(getByTestId('send-btn'));

      // Continua no passo 5 de 10 e explica o que fazer.
      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/não entendi a altura/i));
      expect(getByText('5 / 10')).toBeTruthy();
    });

    it('altura fora da faixa plausível é recusada', async () => {
      const utils = render(
        <ProfileSetupScreen navigation={{} as never} route={{} as never} />,
      );
      const { getByPlaceholderText, getByTestId, getByText } = utils;
      await goToHeight(utils);

      fireEvent.changeText(getByPlaceholderText('Digite aqui...'), '999');
      fireEvent.press(getByTestId('send-btn'));

      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/altura não parece certa/i));
      expect(getByText('5 / 10')).toBeTruthy();
    });
  });

  it('mostra a causa real quando o backend explica o erro (helper web-safe)', async () => {
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockProfileSetup.mockRejectedValue({
      response: { data: { message: 'Altura deve ser um número' } },
    });

    await completeOnboarding(
      render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
    );

    await waitFor(() => expect(mockShowAlert).toHaveBeenCalled());
    expect(mockShowAlert.mock.calls[0]![0]).toBe('Erro');
    expect(mockShowAlert.mock.calls[0]![1]).toContain('Altura deve ser um número');
    // Alert.alert é no-op no react-native-web: o erro sumia no navegador.
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('marca o perfil como completo ao salvar (destrava o gate do R6)', async () => {
    await completeOnboarding(
      render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
    );

    await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
  });

  it('não marca o perfil como completo quando salvar falha', async () => {
    mockProfileSetup.mockRejectedValue(new Error('offline'));

    await completeOnboarding(
      render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
    );

    await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
    expect(mockSetProfileComplete).not.toHaveBeenCalled();
  });

  it('reenviar depois de uma falha não duplica a resposta na conversa', async () => {
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockProfileSetup.mockRejectedValueOnce(new Error('offline'));
    const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);

    await completeOnboarding(utils);
    await waitFor(() => expect(mockShowAlert).toHaveBeenCalledWith('Erro', expect.any(String)));

    // Toca de novo na última opção: é assim que o usuário reenvia.
    fireEvent.press(utils.getAllByText('Neutro').at(-1)!);
    await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));

    // Lê os dados do FlatList (ele só renderiza as primeiras bolhas no teste).
    // Antes a resposta entrava de novo com o mesmo id: bolha em dobro e chave
    // duplicada no keyExtractor.
    const data = utils.UNSAFE_getByType(FlatList).props.data as { id: string }[];
    const ids = data.map((m) => m.id);
    expect(ids.filter((id) => id === 'user-gender')).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
    spy.mockRestore();
  });

  it('não autentica quando salvar o perfil falha', async () => {
    mockProfileSetup.mockRejectedValue(new Error('offline'));

    await completeOnboarding(
      render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
    );

    await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
    expect(mockSetToken).not.toHaveBeenCalled();
  });
  describe('sexo, idade e nível de atividade (o coach não repergunta)', () => {
    it('validateStep aceita idade inteira plausível', () => {
      expect(validateStep('age', '30')).toEqual({ ok: true, value: '30' });
      expect(validateStep('age', '30 anos')).toEqual({ ok: true, value: '30' });
    });

    it.each(['12', '101', 'abc'])('validateStep recusa idade "%s" com motivo amigável', (raw) => {
      const check = validateStep('age', raw);
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.reason).toMatch(/idade|anos/i);
    });

    it('idade inválida não avança o passo — o Coach repergunta', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      const { getByPlaceholderText, getByTestId, getByText, findByText } = utils;

      fireEvent.changeText(getByPlaceholderText('Digite aqui...'), 'João');
      fireEvent.press(getByTestId('send-btn'));
      await findByText(/qual é o seu sexo/i);
      fireEvent.press(getByText('Feminino'));
      await findByText(/quantos anos você tem/i);

      fireEvent.changeText(getByPlaceholderText('Digite aqui...'), 'abc');
      fireEvent.press(getByTestId('send-btn'));

      await findByText(/não entendi a idade/i);
      expect(getByText('3 / 10')).toBeTruthy();
    });

    it('envia sexo, idade e nível de atividade escolhidos', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { sex: 'Feminino', age: '30', activity: 'Moderado' },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({
        sex: 'female',
        age: 30,
        activityLevel: 'moderate',
        coachGender: 'neutral',
      });
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
    });
  });

  describe('biotipo em linguagem leiga e "Ajude-me a descobrir"', () => {
    it('mostra os biotipos em linguagem leiga e a opção de descobrir', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToBodyType(utils);

      for (const title of [
        'Magro / Acelerado (Ectomorfo)',
        'Atlético / Versátil (Mesomorfo)',
        'Largo (Endomorfo)',
        'Ajude-me a descobrir',
      ]) {
        expect(utils.getByText(title)).toBeTruthy();
      }
      expect(utils.queryByText('Não sei')).toBeNull();
    });

    it('o mentor faz as perguntas, conclui o biotipo e segue para a altura', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      const { getByText, findByText, queryByText, queryByPlaceholderText } = utils;
      await goToBodyType(utils);

      fireEvent.press(getByText('Ajude-me a descobrir'));
      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/envolva o pulso/i));
      expect(getByText('Os dedos se sobrepõem')).toBeTruthy();
      expect(getByText('Os dedos só se encostam')).toBeTruthy();
      expect(getByText('Os dedos não se encostam')).toBeTruthy();
      // As cards do biotipo saem de cena e a resposta é só por card.
      expect(queryByText('Largo (Endomorfo)')).toBeNull();
      expect(queryByPlaceholderText('Digite aqui...')).toBeNull();
      // Sub-perguntas não contam no progresso.
      expect(getByText('4 / 10')).toBeTruthy();

      fireEvent.press(getByText('Os dedos se sobrepõem'));
      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/seu peso costuma reagir/i));
      expect(getByText('4 / 10')).toBeTruthy();

      fireEvent.press(getByText('Quase não muda'));
      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/combina mais com o seu corpo/i));
      expect(getByText('4 / 10')).toBeTruthy();

      fireEvent.press(getByText('Atlético'));
      await findByText('5 / 10');

      const data = chatData(utils);
      const coachTexts = data.filter((m) => m.role === 'coach').map((m) => m.text);
      expect(coachTexts).toContain(
        'Pelo que você me contou, seu biotipo é Magro / Acelerado (Ectomorfo).',
      );
      expect(lastCoachMessage(utils)).toMatch(/qual é a sua altura/i);
      expect(data.filter((m) => m.role === 'user').map((m) => m.text)).toEqual([
        'João',
        'Masculino',
        '30',
        'Ajude-me a descobrir',
        'Os dedos se sobrepõem',
        'Quase não muda',
        'Atlético',
      ]);
      const ids = data.map((m) => m.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(queryByPlaceholderText('Digite aqui...')).toBeTruthy();
    });

    it('envia o biotipo descoberto, nunca "discover"', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { bodyTypeQuiz: ['Os dedos se sobrepõem', 'Quase não muda', 'Atlético'] },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({ bodyType: 'ectomorph' });
    });

    it('empate nas respostas conclui mesomorfo e o onboarding continua', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { bodyTypeQuiz: ['Os dedos se sobrepõem', 'Muda um pouco', 'Mais largo e arredondado'] },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({ bodyType: 'mesomorph' });
    });

    it('escolher o biotipo direto envia o valor e mostra o rótulo leigo', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await completeOnboarding(utils);

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({ bodyType: 'ectomorph' });
      expect(chatData(utils).find((m) => m.id === 'user-bodyType')?.text).toBe(
        'Magro / Acelerado (Ectomorfo)',
      );
    });
  });
  /**
   * Revisão final: passos de opção aceitavam qualquer texto digitado, e um
   * toque duplo pulava um passo. Os dois montavam um payload que o backend
   * sempre recusa, e o usuário novo ficava preso no cadastro.
   */
  describe('o onboarding nunca envia um payload que o backend recusa', () => {
    const typeAnswer = (utils: ReturnType<typeof render>, text: string) => {
      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), text);
      fireEvent.press(utils.getByTestId('send-btn'));
    };
    /**
     * Toque duplo real: os dois toques chegam antes do re-render, então os dois
     * rodam com o mesmo closure (o do passo que ainda está na tela). Um
     * fireEvent.press de cada vez não reproduz: entre um e outro o React já
     * re-renderizou e o card antigo saiu da árvore.
     */
    const doubleTap = (utils: ReturnType<typeof render>, title: string) => {
      const card = utils
        .UNSAFE_getAllByType(OnboardingOptionCard)
        .find((c) => c.props.title === title)!;
      act(() => {
        card.props.onPress();
        card.props.onPress();
      });
    };
    async function goToSex(utils: ReturnType<typeof render>) {
      typeAnswer(utils, 'João');
      await utils.findByText('2 / 10');
    }

    it('digitar "masculino" no passo do sexo avança e envia sex "male"', async () => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { typedSex: 'masculino' },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({ sex: 'male' });
    });

    it.each([
      ['Homem', 'male'],
      ['  FEMININO ', 'female'],
      ['mulher', 'female'],
      ['f', 'female'],
    ])('digitar "%s" no passo do sexo vira %s', async (typed, expected) => {
      await completeOnboarding(
        render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />),
        { typedSex: typed },
      );

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      expect(mockProfileSetup.mock.calls[0]![0]).toMatchObject({ sex: expected });
    });

    it('texto que não é uma opção ("banana") repergunta e não avança', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToSex(utils);

      typeAnswer(utils, 'banana');

      await waitFor(() => expect(lastCoachMessage(utils)).toBe('Toque em uma das opções acima 🙂'));
      expect(utils.getByText('2 / 10')).toBeTruthy();
      // As opções continuam na tela para o usuário tocar.
      expect(utils.getByText('Masculino')).toBeTruthy();
    });

    it('toque duplo numa opção do sexo não pula a idade', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToSex(utils);

      doubleTap(utils, 'Masculino');

      await utils.findByText('3 / 10');
      expect(lastCoachMessage(utils)).toMatch(/quantos anos você tem/i);
      expect(utils.queryByText('4 / 10')).toBeNull();
      expect(chatData(utils).filter((m) => m.id === 'user-sex')).toHaveLength(1);
    });

    it('toque duplo na última opção do quiz não pula a altura', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToBodyType(utils);

      fireEvent.press(utils.getByText('Ajude-me a descobrir'));
      fireEvent.press(await utils.findByText('Os dedos se sobrepõem'));
      fireEvent.press(await utils.findByText('Quase não muda'));
      await utils.findByText('Atlético');
      doubleTap(utils, 'Atlético');

      await utils.findByText('5 / 10');
      expect(lastCoachMessage(utils)).toMatch(/qual é a sua altura/i);
      expect(utils.queryByText('6 / 10')).toBeNull();
      const ids = chatData(utils).map((m) => m.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('digitar "discover" no biotipo não abre o quiz — repergunta', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToBodyType(utils);

      typeAnswer(utils, 'discover');

      await waitFor(() => expect(lastCoachMessage(utils)).toBe('Toque em uma das opções acima 🙂'));
      expect(utils.getByText('4 / 10')).toBeTruthy();
      expect(utils.queryByText('Os dedos se sobrepõem')).toBeNull();
    });

    it('digitar "não sei" no biotipo abre o quiz do mentor', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToBodyType(utils);

      typeAnswer(utils, 'não sei');

      await waitFor(() => expect(lastCoachMessage(utils)).toMatch(/envolva o pulso/i));
      expect(utils.getByText('4 / 10')).toBeTruthy();
    });

    it('digitar "atlético" no biotipo vira mesomorph', async () => {
      const utils = render(<ProfileSetupScreen navigation={{} as never} route={{} as never} />);
      await goToBodyType(utils);

      typeAnswer(utils, 'atlético');

      await utils.findByText('5 / 10');
      expect(lastCoachMessage(utils)).toMatch(/qual é a sua altura/i);
      // A bolha mostra o rótulo da opção reconhecida, não o texto cru.
      expect(chatData(utils).find((m) => m.id === 'user-bodyType')?.text).toBe(
        'Atlético / Versátil (Mesomorfo)',
      );
    });

    it.each([
      ['activity', 'sedentario', 'sedentary'],
      ['activity', 'Muito ativo', 'very_active'],
      ['activity', 'ativo', 'active'],
      ['goal', 'perder', 'lose_weight'],
      ['goal', 'maintain', 'maintain'],
      ['bodyType', 'magro', 'ectomorph'],
      ['bodyType', 'Largo', 'endomorph'],
      ['bodyType', 'endomorfo', 'endomorph'],
      ['bodyType', 'quero descobrir', 'discover'],
      ['personality', 'científico', 'scientific'],
      ['gender', 'neutro', 'neutral'],
    ])('matchOption(%s, "%s") → %s', (step, typed, value) => {
      expect(matchOption(step as never, typed)?.value).toBe(value);
    });

    it.each([
      ['goal', 'peso'], // ambíguo: perder ou manter
      ['bodyType', 'discover'],
      ['sex', 'x'],
      ['activity', 'banana'],
      ['name', 'João'], // passo sem opções
    ])('matchOption(%s, "%s") não casa', (step, typed) => {
      expect(matchOption(step as never, typed)).toBeNull();
    });

    describe('findInvalidStep (rede de segurança antes de enviar)', () => {
      const valid = {
        name: 'João',
        sex: 'male',
        age: '30',
        bodyType: 'ectomorph',
        height: '180',
        weight: '80',
        activity: 'light',
        goal: 'lose_weight',
        personality: 'motivational',
        gender: 'neutral',
      } as const;

      it('respostas completas e válidas passam', () => {
        expect(findInvalidStep({ ...valid })).toBeNull();
      });

      it('biotipo ausente não bloqueia (vira "unknown")', () => {
        expect(findInvalidStep({ ...valid, bodyType: undefined })).toBeNull();
      });

      it.each([
        ['sex', { sex: 'banana' }],
        ['sex', { sex: undefined }],
        ['age', { age: '200' }],
        ['age', { age: undefined }],
        ['name', { name: '' }],
        ['height', { height: undefined }],
        ['weight', { weight: 'abc' }],
        ['activity', { activity: 'Leve' }],
        ['goal', { goal: undefined }],
        ['personality', { personality: 'discover' }],
        ['gender', { gender: 'other' }],
      ])('aponta o passo %s quando %o', (step, patch) => {
        expect(findInvalidStep({ ...valid, ...patch })).toBe(step);
      });
    });
  });

  describe('cupom de indicação no fim do cadastro', () => {
    const NO_LINK = 'Tem um cupom de indicação? Se tiver, me manda aqui.';
    const SUFFIX = ' Me manda outro cupom ou toque em "Seguir sem cupom".';
    const INVALID_COUPON =
      'Esse cupom não parece certo. Me manda os 6 caracteres do cupom ou toque em "Seguir sem cupom".';
    const renderScreen = () =>
      render(<ProfileSetupScreen navigation={mockNavigation as never} route={{} as never} />);
    const EXPIRED = 'Sua sessão expirou. Entre de novo para terminar o cadastro.';
    const EXPIRED_SAVED = 'Sua sessão expirou. Entre de novo.';
    const expectBackToLogin = (message = EXPIRED) => {
      expect(mockShowAlert).toHaveBeenCalledWith('Sessão expirada', message);
      expect(mockNavigation.reset).toHaveBeenCalledWith({
        index: 1,
        routes: [{ name: 'Welcome' }, { name: 'Login' }],
      });
    };
    const enable = () => mockReferralConfig.mockResolvedValue({ enabled: true, rewardCredits: 15 });

    it('com a chave desligada, envia o perfil logo depois do gênero, sem pergunta de cupom', async () => {
      const utils = renderScreen();
      await completeOnboarding(utils);

      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(chatData(utils).some((m) => /cupom/i.test(m.text))).toBe(false);
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockReferralRedeem).not.toHaveBeenCalled();
    });

    it('sem código pendente pergunta o cupom; "Não tenho cupom" envia sem resgatar', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      await utils.findByText('11 / 11');
      expect(lastCoachMessage(utils)).toBe(NO_LINK);
      expect(mockProfileSetup).not.toHaveBeenCalled();

      fireEvent.press(utils.getByText('Não tenho cupom'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockProfileSetup).toHaveBeenCalledTimes(1);
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockReferralRedeem).not.toHaveBeenCalled();
    });

    it('com o cupom do link: confere, salva o perfil, resgata e só então autentica', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const order: string[] = [];
      mockReferralCheck.mockImplementation(async (code: string) => {
        order.push(`check:${code}`);
        return { valid: true, code };
      });
      mockProfileSetup.mockImplementation(async () => {
        order.push('profileSetup');
        return { success: true };
      });
      mockReferralRedeem.mockImplementation(async (code: string) => {
        order.push(`redeem:${code}`);
        return { granted: true };
      });
      mockSetToken.mockImplementation(() => order.push('setToken'));

      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      expect(lastCoachMessage(utils)).toBe('Você chegou com o cupom K7MX3P. Quer usar?');

      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(order).toEqual(['check:K7MX3P', 'profileSetup', 'redeem:K7MX3P', 'setToken']);
      expect(mockProfileSetup.mock.calls[0]![0]).not.toHaveProperty('coupon');
      expect(useReferralStore.getState().code).toBeNull();
      expect(useReferralStore.getState().retry).toBeNull();
    });

    it('"Não usar" não resgata e apaga o código pendente', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Não usar'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockReferralRedeem).not.toHaveBeenCalled();
      expect(useReferralStore.getState().code).toBeNull();
    });

    it('código digitado com minúsculas e espaços é conferido normalizado', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), 'k7m x3p');
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalledWith('K7MX3P'));
      expect(mockReferralCheck).toHaveBeenCalledWith('K7MX3P');
    });

    it('cupom recusado: o coach explica e "Seguir sem cupom" conclui sem resgatar', async () => {
      enable();
      const refusal = 'Este cupom é seu: ele serve para indicar outras pessoas.';
      mockReferralCheck.mockRejectedValue({ response: { status: 422, data: { message: refusal } } });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), 'ABCDEF');
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(lastCoachMessage(utils)).toBe(refusal + SUFFIX));
      expect(chatData(utils).some((m) => m.role === 'user' && m.text === 'ABCDEF')).toBe(true);
      expect(mockProfileSetup).not.toHaveBeenCalled();

      fireEvent.press(await utils.findByText('Seguir sem cupom'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockReferralRedeem).not.toHaveBeenCalled();
    });

    it('resgate sem rede: conclui o cadastro, guarda o código e avisa', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      mockReferralRedeem.mockRejectedValue(new Error('Network Error'));
      const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockSetToken).toHaveBeenCalled();
      // Só o próprio usuário pode ter o cupom reenviado; o código do link some.
      expect(useReferralStore.getState().code).toBeNull();
      expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: '1' });
      // Aviso pelo helper que funciona na web (Alert.alert é no-op no react-native-web).
      expect(mockShowAlert).toHaveBeenCalledWith('Cupom', 'Não deu para aplicar o cupom agora. Seu cadastro foi concluído.');
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('texto que não é cupom: o coach pede os 6 caracteres e fica no passo, sem conferir', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), 'x'.repeat(40));
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(lastCoachMessage(utils)).toBe(INVALID_COUPON));
      expect(utils.getByText('11 / 11')).toBeTruthy();
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockProfileSetup).not.toHaveBeenCalled();

      fireEvent.press(await utils.findByText('Seguir sem cupom'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockReferralRedeem).not.toHaveBeenCalled();
      expect(useReferralStore.getState().retry).toBeNull();
    });

    it('"não tenho" digitado também fica no passo, sem conferir', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), 'não tenho');
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(lastCoachMessage(utils)).toBe(INVALID_COUPON));
      expect(mockReferralCheck).not.toHaveBeenCalled();
      expect(mockProfileSetup).not.toHaveBeenCalled();
    });

    it('mensagem de compartilhar colada vira o código', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(
        utils.getByPlaceholderText('Digite aqui...'),
        'Usa meu cupom K7MX3P e ganha 15 créditos no calorIA!',
      );
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalledWith('K7MX3P'));
      expect(mockReferralCheck).toHaveBeenCalledWith('K7MX3P');
    });

    it('link colado vira o código', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');

      fireEvent.changeText(
        utils.getByPlaceholderText('Digite aqui...'),
        'olha: https://app.caloriaoficial.com.br/convite?c=k7m2qx',
      );
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalledWith('K7M2QX'));
      expect(mockReferralCheck).toHaveBeenCalledWith('K7M2QX');
    });

    it.each([
      ['429', { response: { status: 429 } }, { code: 'K7MX3P', userId: '1' }],
      ['503', { response: { status: 503 } }, { code: 'K7MX3P', userId: '1' }],
      ['400', { response: { status: 400 } }, null],
      // 401 sem fim de sessão (o refresh caiu por rede): a nova tentativa fica.
      ['401', { response: { status: 401 } }, { code: 'K7MX3P', userId: '1' }],
      ['409', { response: { status: 409 } }, null],
      ['410', { response: { status: 410 } }, null],
      ['422', { response: { status: 422 } }, null],
    ])('resgate com erro %s define a nova tentativa só quando dá para tentar de novo', async (_n, error, expected) => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P', retry: { code: 'OLD222', userId: '1' } });
      mockReferralRedeem.mockRejectedValue(error);
      const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(useReferralStore.getState().code).toBeNull();
      expect(useReferralStore.getState().retry).toEqual(expected);
      spy.mockRestore();
    });

    it('config falhou: segue sem perguntar o cupom e conclui o cadastro', async () => {
      mockReferralConfig.mockRejectedValue(new Error('offline'));
      const utils = renderScreen();
      await completeOnboarding(utils);

      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(chatData(utils).some((m) => /cupom/i.test(m.text))).toBe(false);
    });

    it('usa o mesmo cache da config: o cadastro faz uma chamada só', async () => {
      enable();
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('11 / 11');
      const hook = renderHook(() => useReferralsEnabled());
      await waitFor(() => expect(hook.result.current).toBe(true));
      expect(mockReferralConfig).toHaveBeenCalledTimes(1);
    });

    it('resgate recusado com 409: conclui o cadastro e apaga o código', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      mockReferralRedeem.mockRejectedValue({
        response: { status: 409, data: { message: 'Você já recebeu um bônus de boas-vindas.' } },
      });
      const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(useReferralStore.getState().code).toBeNull();
      expect(useReferralStore.getState().retry).toBeNull();
      spy.mockRestore();
    });

    it('espera a configuração (coach digitando) quando ela ainda não chegou', async () => {
      let resolveConfig!: (c: { enabled: boolean; rewardCredits: number }) => void;
      mockReferralConfig.mockReturnValue(
        new Promise((resolve) => {
          resolveConfig = resolve;
        }),
      );
      const utils = renderScreen();
      await completeOnboarding(utils);

      expect(await utils.findByLabelText('Coach IA esta digitando')).toBeTruthy();
      expect(mockProfileSetup).not.toHaveBeenCalled();

      await act(async () => resolveConfig({ enabled: true, rewardCredits: 15 }));
      await waitFor(() => expect(lastCoachMessage(utils)).toBe(NO_LINK));
      expect(utils.queryByLabelText('Coach IA esta digitando')).toBeNull();
      expect(mockProfileSetup).not.toHaveBeenCalled();
    });

    it('toque duplo em "Usar" confere e resgata uma vez só', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      const use = await utils.findByText('Usar K7MX3P');
      fireEvent.press(use);
      fireEvent.press(use);
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockReferralCheck).toHaveBeenCalledTimes(1);
      expect(mockProfileSetup).toHaveBeenCalledTimes(1);
      expect(mockReferralRedeem).toHaveBeenCalledTimes(1);
    });

    it('grava a nova tentativa ANTES do resgate responder (fechar o app no meio não perde o cupom)', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      let retryDuringRedeem: unknown = 'not-called';
      let resolveRedeem!: (v: unknown) => void;
      mockReferralRedeem.mockImplementation(() => {
        retryDuringRedeem = useReferralStore.getState().retry;
        return new Promise((resolve) => {
          resolveRedeem = resolve;
        });
      });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalled());
      expect(retryDuringRedeem).toEqual({ code: 'K7MX3P', userId: '1' });
      expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: '1' });
      expect(mockSetToken).not.toHaveBeenCalled();

      await act(async () => resolveRedeem({ granted: true }));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(useReferralStore.getState().retry).toBeNull();
    });

    it('401 que encerra a sessão durante o resgate: não restaura a sessão nem recria a tentativa', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      mockReferralRedeem.mockImplementation(async () => {
        // O interceptor: refresh recusado → clearToken (apaga a sessão e o
        // cupom do link; a nova tentativa é da conta e fica).
        Object.assign(mockAuthState, { pendingAuth: null, token: null, user: null });
        useReferralStore.setState({ code: null });
        throw { response: { status: 401 } };
      });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalled());
      await act(async () => {});
      await waitFor(() => expect(utils.queryByLabelText('Coach IA esta digitando')).toBeNull());
      expect(mockSetToken).not.toHaveBeenCalled();
      expect(mockSetProfileComplete).not.toHaveBeenCalled();
      // O cupom confirmado não se perde: reenviado no próximo login da conta.
      expect(useReferralStore.getState().retry).toEqual({ code: 'K7MX3P', userId: '1' });
      // Sem "Seu cadastro foi concluído": o perfil já foi salvo, então só "entre de novo".
      await waitFor(() => expect(mockNavigation.reset).toHaveBeenCalled());
      expectBackToLogin(EXPIRED_SAVED);
      expect(mockShowAlert).toHaveBeenCalledTimes(1);
    });

    it('sessão encerrada enquanto o perfil salvava: não resgata nem autentica', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      mockProfileSetup.mockImplementation(async () => {
        Object.assign(mockAuthState, { pendingAuth: null, token: null, user: null });
        return { success: true };
      });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockProfileSetup).toHaveBeenCalled());
      await act(async () => {});
      expect(mockReferralRedeem).not.toHaveBeenCalled();
      expect(mockSetToken).not.toHaveBeenCalled();
      expect(mockSetProfileComplete).not.toHaveBeenCalled();
      await waitFor(() => expect(mockNavigation.reset).toHaveBeenCalled());
      // profileSetup respondeu: o perfil está salvo.
      expectBackToLogin(EXPIRED_SAVED);
    });

    it('401 que encerra a sessão ao salvar o perfil: volta ao login em vez do "Erro"', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      mockProfileSetup.mockImplementation(async () => {
        Object.assign(mockAuthState, { pendingAuth: null, token: null, user: null });
        throw { response: { status: 401 } };
      });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockNavigation.reset).toHaveBeenCalled());
      expectBackToLogin();
      expect(mockShowAlert).not.toHaveBeenCalledWith('Erro', expect.anything());
      expect(mockReferralRedeem).not.toHaveBeenCalled();
      expect(mockSetToken).not.toHaveBeenCalled();
    });

    it('refresh durante o resgate: autentica com os tokens NOVOS de pendingAuth', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const renewed = { token: 'new-tok', refreshToken: 'new-refresh', user: pendingAuth.user };
      mockReferralRedeem.mockImplementation(async () => {
        // O interceptor renovou a sessão do onboarding (setPendingAuth).
        mockAuthState.pendingAuth = renewed;
        return { granted: true };
      });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockSetToken).toHaveBeenCalledTimes(1);
      expect(mockSetToken).toHaveBeenCalledWith('new-tok', pendingAuth.user, 'new-refresh');
    });

    it('cupom recusado no resgate (409) avisa pelo helper web-safe com a mensagem do servidor', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const message = 'Você já recebeu um bônus de boas-vindas.';
      mockReferralRedeem.mockRejectedValue({ response: { status: 409, data: { message } } });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });

      fireEvent.press(await utils.findByText('Usar K7MX3P'));
      await waitFor(() => expect(mockSetProfileComplete).toHaveBeenCalledWith(true));
      expect(mockShowAlert).toHaveBeenCalledWith('Cupom', message);
    });

    it('texto inválido com cupom do link: o re-pedido mantém "Usar X" além de "Seguir sem cupom"', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      const utils = renderScreen();
      await completeOnboarding(utils, { total: 11 });
      await utils.findByText('Usar K7MX3P');

      fireEvent.changeText(utils.getByPlaceholderText('Digite aqui...'), 'x'.repeat(40));
      fireEvent.press(utils.getByTestId('send-btn'));

      await waitFor(() => expect(lastCoachMessage(utils)).toBe(INVALID_COUPON));
      expect(utils.getByText('Seguir sem cupom')).toBeTruthy();
      fireEvent.press(utils.getByText('Usar K7MX3P'));
      await waitFor(() => expect(mockReferralRedeem).toHaveBeenCalledWith('K7MX3P'));
      expect(mockReferralCheck).toHaveBeenCalledWith('K7MX3P');
    });

    it('sessão expirada: não atualiza estado depois do reset (tela desmontada)', async () => {
      enable();
      useReferralStore.setState({ code: 'K7MX3P' });
      // React 19 não avisa de setState depois de desmontar: registra à mão.
      let unmounted = false;
      const lateUpdates: unknown[] = [];
      const realUseState = jest.requireActual('react').useState as typeof React.useState;
      mockUseStateWrap = (initial: unknown) => {
        const [value, set] = realUseState(initial);
        return [
          value,
          (next: unknown) => {
            if (unmounted) lateUpdates.push(next);
            set(next as never);
          },
        ];
      };
      let utils!: ReturnType<typeof render>;
      mockNavigation.reset.mockImplementation(() => {
        // Trocar a rota desmonta o ProfileSetup.
        utils.unmount();
        unmounted = true;
      });
      mockProfileSetup.mockImplementation(async () => {
        Object.assign(mockAuthState, { pendingAuth: null, token: null, user: null });
        throw { response: { status: 401 } };
      });
      try {
        utils = renderScreen();
        await completeOnboarding(utils, { total: 11 });
        fireEvent.press(await utils.findByText('Usar K7MX3P'));
        await waitFor(() => expect(mockNavigation.reset).toHaveBeenCalled());
        await act(async () => {});
        expect(lateUpdates).toEqual([]);
      } finally {
        mockUseStateWrap = null;
        mockNavigation.reset.mockReset();
      }
    });
  });
});
