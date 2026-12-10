import React, { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { authService, ProfileSetupPayload } from '@shared/services/auth.service';
import { useAuthStore } from '@features/auth/store';
import {
  normalizeReferralCode,
  referralErrorMessage,
  referralsService,
} from '@shared/services/referrals.service';
import { extractReferralCode, useReferralStore } from '@features/referrals/store';
import { showAlert } from '@shared/utils/show-alert';
import { loadReferralsEnabled } from '@features/referrals/useReferralsEnabled';
import { TypingIndicator } from '@features/coach/components/TypingIndicator';
import { Text, screenShellStyle } from '@shared/components';
import { OnboardingChatBubble } from '../components/OnboardingChatBubble';
import { OnboardingOptionCard } from '../components/OnboardingOptionCard';
import { OnboardingProgressBar } from '../components/OnboardingProgressBar';
import { BODY_TYPE_LABELS, BODY_TYPE_QUIZ, BodyTypeKey, scoreBodyType } from '../bodyTypeQuiz';
import { colors, typography, spacing } from '@theme';
import type { AuthStackScreenProps } from '@navigation/types';
import { BODY_LIMITS } from '@shared/utils/body-limits';

type Step =
  | 'name'
  | 'sex'
  | 'age'
  | 'bodyType'
  | 'height'
  | 'weight'
  | 'activity'
  | 'goal'
  | 'personality'
  | 'gender'
  | 'coupon';

/**
 * Sexo, idade e nível de atividade são do PRÓPRIO usuário (o coach precisa
 * deles para calcular as calorias). Sem eles no cadastro, o coach perguntava
 * de novo e o usuário achava que já tinha respondido. `gender` é outra coisa:
 * o gênero do mentor.
 */
const STEPS: Step[] = [
  'name',
  'sex',
  'age',
  'bodyType',
  'height',
  'weight',
  'activity',
  'goal',
  'personality',
  'gender',
  // Só existe com a chave do cupom ligada (GET /referrals/config); sempre o último.
  'coupon',
];

/** Passos sem o cupom: é o total do progresso com a chave desligada. */
const BASE_STEP_COUNT = STEPS.length - 1;

const QUESTIONS: Record<Step, string> = {
  name: 'Como você gostaria de ser chamado?',
  sex: 'Qual é o seu sexo? (usamos para calcular suas calorias)',
  age: 'Quantos anos você tem?',
  bodyType: 'Qual é o seu biotipo?',
  height: 'Qual é a sua altura? (cm)',
  weight: 'Qual é o seu peso atual? (kg)',
  activity: 'Com que frequência você se exercita?',
  goal: 'Qual é o seu objetivo principal?',
  personality: 'Como você prefere que seu coach seja?',
  gender: 'Qual o gênero do seu mentor (o coach)?',
  // Com o cupom do link a pergunta é outra (couponQuestion).
  coupon: 'Tem um cupom de indicação? Se tiver, me manda aqui.',
};

type OptionDef = { value: string; emoji: string; title: string; description: string };

/**
 * Valor só da tela: abre o quiz do mentor em vez de virar resposta. Nunca vai
 * ao backend — o quiz termina gravando ectomorph/mesomorph/endomorph.
 */
const DISCOVER_BODY_TYPE = 'discover';

const OPTIONS: Partial<Record<Step, OptionDef[]>> = {
  sex: [
    { value: 'male', emoji: '👨', title: 'Masculino', description: '' },
    { value: 'female', emoji: '👩', title: 'Feminino', description: '' },
  ],
  bodyType: [
    // Usuário leigo não sabe o que é "Ectomorfo": o rótulo leigo vem primeiro.
    { value: 'ectomorph', emoji: '🦴', title: BODY_TYPE_LABELS.ectomorph, description: 'Dificuldade para ganhar peso, metabolismo rápido' },
    { value: 'mesomorph', emoji: '💪', title: BODY_TYPE_LABELS.mesomorph, description: 'Ganha músculo com facilidade, corpo naturalmente definido' },
    { value: 'endomorph', emoji: '🏋️', title: BODY_TYPE_LABELS.endomorph, description: 'Ganha peso com facilidade, estrutura mais larga' },
    { value: DISCOVER_BODY_TYPE, emoji: '❓', title: 'Ajude-me a descobrir', description: 'O mentor faz algumas perguntas rápidas' },
  ],
  activity: [
    { value: 'sedentary', emoji: '🛋️', title: 'Sedentário', description: 'Pouco ou nenhum exercício' },
    { value: 'light', emoji: '🚶', title: 'Leve', description: '1 a 3 vezes por semana' },
    { value: 'moderate', emoji: '🏃', title: 'Moderado', description: '3 a 5 vezes por semana' },
    { value: 'active', emoji: '🏋️', title: 'Ativo', description: '6 a 7 vezes por semana' },
    { value: 'very_active', emoji: '🔥', title: 'Muito ativo', description: 'Treino intenso ou 2x por dia' },
  ],
  goal: [
    { value: 'lose_weight', emoji: '📉', title: 'Perder peso', description: 'Reduzir gordura corporal com saúde' },
    { value: 'gain_muscle', emoji: '📈', title: 'Ganhar massa', description: 'Aumentar músculo e força' },
    { value: 'maintain', emoji: '⚖️', title: 'Manter peso', description: 'Estabilizar o peso atual' },
    { value: 'health', emoji: '🌱', title: 'Melhorar saúde', description: 'Alimentação equilibrada e bem-estar' },
  ],
  personality: [
    { value: 'motivational', emoji: '🔥', title: 'Motivador', description: 'Energia e incentivo constante' },
    { value: 'direct', emoji: '🎯', title: 'Direto', description: 'Respostas objetivas sem rodeios' },
    { value: 'empathetic', emoji: '🤝', title: 'Empático', description: 'Compreensivo e acolhedor' },
    { value: 'scientific', emoji: '🔬', title: 'Científico', description: 'Baseado em evidências e dados' },
  ],
  gender: [
    { value: 'male', emoji: '👨', title: 'Masculino', description: '' },
    { value: 'female', emoji: '👩', title: 'Feminino', description: '' },
    { value: 'neutral', emoji: '🧑', title: 'Neutro', description: 'Sem gênero definido' },
  ],
};

/**
 * R1: o onboarding usa UM TextInput genérico para todos os passos de texto
 * livre, sem máscara. `Number("1,80")` é NaN, e `JSON.stringify` manda NaN como
 * `null` — que o backend rejeita (`z.number().optional()` aceita `undefined`,
 * não `null`). O usuário tomava "Não foi possível salvar seu perfil", repetia a
 * mesma resposta e ficava preso no onboarding para sempre.
 *
 * Aceitar a vírgula é deliberado: "1,80" é como se escreve em português.
 * Recusar seria culpar o usuário por acertar.
 */
function parseNumber(raw: string): number | null {
  const cleaned = raw.replace(',', '.').replace(/[^\d.]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const MIN_HEIGHT_CM = BODY_LIMITS.heightCm.min;
const MAX_HEIGHT_CM = BODY_LIMITS.heightCm.max;
const MIN_WEIGHT_KG = BODY_LIMITS.weightKg.min;
const MAX_WEIGHT_KG = BODY_LIMITS.weightKg.max;
const MIN_AGE = BODY_LIMITS.age.min;
const MAX_AGE = BODY_LIMITS.age.max;

type StepCheck = { ok: true; value: string } | { ok: false; reason: string };

export function validateStep(step: Step, raw: string): StepCheck {
  const value = raw.trim();

  if (step === 'name') {
    if (value.length < 2) {
      return { ok: false, reason: 'Preciso de pelo menos duas letras. Como posso te chamar?' };
    }
    return { ok: true, value: value.slice(0, 100) };
  }

  if (step === 'age') {
    const n = parseNumber(value);
    if (n === null || !Number.isInteger(Math.round(n))) {
      return {
        ok: false,
        reason: 'Não entendi a idade. Me manda só o número, em anos — por exemplo: 30.',
      };
    }
    const years = Math.round(n);
    if (years < MIN_AGE || years > MAX_AGE) {
      return {
        ok: false,
        reason: `Essa idade não parece certa. Me manda entre ${MIN_AGE} e ${MAX_AGE} anos — por exemplo: 30.`,
      };
    }
    return { ok: true, value: String(years) };
  }

  if (step === 'height') {
    const n = parseNumber(value);
    if (n === null) {
      return {
        ok: false,
        reason: 'Não entendi a altura. Me manda só o número, em centímetros — por exemplo: 180.',
      };
    }
    // Aceita metros (1,80) e centímetros (180) no mesmo campo.
    const cm = Math.round(n < 3 ? n * 100 : n);
    if (cm < MIN_HEIGHT_CM || cm > MAX_HEIGHT_CM) {
      return {
        ok: false,
        reason: `Essa altura não parece certa. Me manda entre ${MIN_HEIGHT_CM} e ${MAX_HEIGHT_CM} cm — por exemplo: 180.`,
      };
    }
    return { ok: true, value: String(cm) };
  }

  if (step === 'weight') {
    const n = parseNumber(value);
    if (n === null) {
      return {
        ok: false,
        reason: 'Não entendi o peso. Me manda só o número, em quilos — por exemplo: 80,5.',
      };
    }
    const kg = Math.round(n * 10) / 10;
    if (kg < MIN_WEIGHT_KG || kg > MAX_WEIGHT_KG) {
      return {
        ok: false,
        reason: `Esse peso não parece certo. Me manda entre ${MIN_WEIGHT_KG} e ${MAX_WEIGHT_KG} kg — por exemplo: 80,5.`,
      };
    }
    return { ok: true, value: String(kg) };
  }

  if (step === 'coupon') {
    // Vazio é "sem cupom" (as opções mandam ''). Texto colado (mensagem de
    // compartilhar, link) vira o código; nada válido, o Coach pede de novo e
    // o servidor nunca recebe um código fora do formato.
    if (!value.trim()) return { ok: true, value: '' };
    const code = extractReferralCode(value);
    return code ? { ok: true, value: code } : { ok: false, reason: COUPON_INVALID };
  }

  return { ok: true, value };
}

/** Minúsculas, sem acento e sem espaço nas pontas: "  Atlético " → "atletico". */
function normalize(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Como as pessoas escrevem o sexo sem tocar na opção. */
const SEX_SYNONYMS: Record<string, string> = {
  m: 'male',
  homem: 'male',
  masculino: 'male',
  f: 'female',
  mulher: 'female',
  feminino: 'female',
};

/** "Ajude-me a descobrir" digitado. O valor interno 'discover' NÃO conta. */
const DISCOVER_KEYWORDS = ['ajude', 'nao sei', 'descobrir'];

const RETRY_PICK_OPTION = 'Toque em uma das opções acima 🙂';

/**
 * Texto livre num passo de opções: o backend só aceita os valores dos cards.
 * Antes o texto ia cru ("banana", "masculino") e o perfil era sempre recusado,
 * deixando o usuário novo preso no cadastro. Casa o texto com uma opção ou
 * devolve null (o Coach repergunta).
 */
export function matchOption(step: Step, raw: string): OptionDef | null {
  const options = OPTIONS[step];
  if (!options) return null;
  const text = normalize(raw);
  if (!text) return null;

  const real = options.filter((o) => o.value !== DISCOVER_BODY_TYPE);
  if (step === 'bodyType' && DISCOVER_KEYWORDS.some((k) => text.includes(k))) {
    return options.find((o) => o.value === DISCOVER_BODY_TYPE) ?? null;
  }
  if (step === 'sex' && SEX_SYNONYMS[text]) {
    return real.find((o) => o.value === SEX_SYNONYMS[text]) ?? null;
  }

  const exact = real.find((o) => normalize(o.value) === text || normalize(o.title) === text);
  if (exact) return exact;

  // Parcial ("magro", "perder", "muito ativo"): só com 3+ letras e só se for
  // de UMA opção — "peso" serve para duas metas, então repergunta.
  if (text.length < 3) return null;
  const partial = real.filter((o) => {
    const title = normalize(o.title);
    return title.includes(text) || text.includes(title);
  });
  return partial.length === 1 ? partial[0]! : null;
}

const REQUIRED_STEPS: Step[] = STEPS.filter((s) => s !== 'bodyType' && s !== 'coupon');

/**
 * Rede de segurança antes de enviar: o primeiro passo obrigatório sem resposta
 * válida, ou null. O biotipo pode faltar (vai como 'unknown').
 */
export function findInvalidStep(answers: Partial<Record<Step, string | undefined>>): Step | null {
  for (const step of REQUIRED_STEPS) {
    const value = answers[step];
    if (value === undefined) return step;
    const options = OPTIONS[step];
    if (options) {
      if (!options.some((o) => o.value === value && o.value !== DISCOVER_BODY_TYPE)) return step;
    } else if (!validateStep(step, value).ok) {
      return step;
    }
  }
  return null;
}

/** Extrai a causa que o backend explicou; sem ela, distingue rede de resto. */
function describeSubmitError(error: unknown): string {
  const e = error as {
    response?: { data?: { message?: string } };
    code?: string;
    message?: string;
  };

  const fromServer = e?.response?.data?.message;
  if (typeof fromServer === 'string' && fromServer.trim()) return fromServer;

  const isNetwork =
    e?.code === 'ECONNABORTED' ||
    e?.code === 'ERR_NETWORK' ||
    (typeof e?.message === 'string' && /timeout|network/i.test(e.message));
  if (isNetwork) {
    return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  }

  return 'Não foi possível salvar seu perfil. Tente novamente.';
}

const SESSION_EXPIRED = 'Sua sessão expirou. Entre de novo para terminar o cadastro.';
/** O perfil já foi salvo: falta só entrar de novo. */
const SESSION_EXPIRED_SAVED = 'Sua sessão expirou. Entre de novo.';
const COUPON_REFUSAL_SUFFIX = ' Me manda outro cupom ou toque em "Seguir sem cupom".';
const COUPON_INVALID =
  'Esse cupom não parece certo. Me manda os 6 caracteres do cupom ou toque em "Seguir sem cupom".';
const SKIP_COUPON_OPTION: OptionDef = { value: '', emoji: '➡️', title: 'Seguir sem cupom', description: '' };
const COUPON_NOT_APPLIED = 'Não deu para aplicar o cupom agora. Seu cadastro foi concluído.';
const COUPON_REFUSED_STATUSES = [409, 410, 422];

function errorStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/** Pergunta e opções do cupom: com o código do link, oferece usá-lo. */
function couponQuestion(pending: string | null): { text: string; options: OptionDef[] } {
  if (!pending) {
    return {
      text: QUESTIONS.coupon,
      options: [{ value: '', emoji: '➡️', title: 'Não tenho cupom', description: '' }],
    };
  }
  return {
    text: `Você chegou com o cupom ${pending}. Quer usar?`,
    options: [
      { value: pending, emoji: '🎟️', title: `Usar ${pending}`, description: '' },
      { value: '', emoji: '➡️', title: 'Não usar', description: '' },
    ],
  };
}

/** Recusas definitivas do servidor: a nova tentativa não adianta. */
const COUPON_FINAL_STATUSES = [400, 409, 410, 422];

/**
 * Dono da sessão atual, lido do store (não do closure do render): depois de
 * cada await o interceptor pode ter encerrado a sessão (401 com refresh
 * recusado) ou renovado os tokens do onboarding (setPendingAuth).
 */
function currentSessionUserId(): string | null {
  const s = useAuthStore.getState();
  if (s.pendingAuth) return s.pendingAuth.user.id;
  return s.token && s.user ? s.user.id : null;
}

/**
 * Resgata depois do perfil salvo. Nunca lança: falha no cupom não impede
 * concluir o cadastro. O cupom do link sempre sai do store aqui.
 *
 * A nova tentativa (só deste usuário) é gravada ANTES do resgate: fechar o app
 * com a chamada em voo não perde o cupom confirmado (o resgate no servidor é
 * idempotente; repetir devolve granted:false). Sai em resultado definitivo
 * (sucesso ou 400/409/410/422) e fica nos demais (rede, 5xx, 429, 401).
 */
async function redeemCoupon(
  code: string,
  userId: string | null,
  sessionAlive: () => boolean,
): Promise<void> {
  const { setCode, setRetry } = useReferralStore.getState();
  setCode(null);
  const retryCode = normalizeReferralCode(code);
  const entry = retryCode && userId ? { code: retryCode, userId } : null;
  setRetry(entry);
  // Só apaga se ainda for a mesma: o fim da sessão (clearToken) já limpou, e
  // "manter" nunca reescreve.
  const clearIfSame = () => {
    const current = useReferralStore.getState().retry;
    if (current && entry && current.code === entry.code && current.userId === entry.userId) {
      useReferralStore.getState().setRetry(null);
    }
  };
  try {
    await referralsService.redeem(code);
    clearIfSame();
  } catch (error) {
    const status = errorStatus(error);
    if (COUPON_FINAL_STATUSES.includes(status ?? 0)) clearIfSame();
    // Sessão encerrada no meio (401): "cadastro concluído" seria mentira.
    if (!sessionAlive()) return;
    if (COUPON_REFUSED_STATUSES.includes(status ?? 0)) {
      showAlert('Cupom', referralErrorMessage(error) ?? COUPON_NOT_APPLIED);
    } else {
      showAlert('Cupom', COUPON_NOT_APPLIED);
    }
  }
}

interface ChatMessage {
  id: string;
  role: 'coach' | 'user';
  text: string;
}

export function ProfileSetupScreen({ navigation }: AuthStackScreenProps<'ProfileSetup'>): React.JSX.Element {
  const setToken = useAuthStore((s) => s.setToken);
  const setProfilePreferences = useAuthStore((s) => s.setProfilePreferences);
  const setProfileComplete = useAuthStore((s) => s.setProfileComplete);
  const user = useAuthStore((s) => s.user);

  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: '0', role: 'coach', text: QUESTIONS.name },
  ]);
  const [inputText, setInputText] = useState('');
  const [answers, setAnswers] = useState<Partial<Record<Step, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  // Ids do FlatList precisam ser únicos: cada repergunta gera uma nova dupla.
  const [retryCount, setRetryCount] = useState(0);
  // "Ajude-me a descobrir": sub-perguntas do mentor dentro do passo bodyType.
  // Não mexem em currentStepIndex, então o progresso fica parado nelas.
  const [quiz, setQuiz] = useState<{ index: number; answers: BodyTypeKey[] } | null>(null);
  const listRef = useRef<FlatList>(null);
  // Toque duplo: os dois toques chegam antes do re-render e rodam com o mesmo
  // closure. Sem esta trava o segundo gravava a resposta no passo seguinte e
  // pulava uma pergunta (ex.: a idade ficava sem resposta). O ref muda na hora;
  // o state, só no próximo render.
  const stepIndexRef = useRef(0);
  const quizIndexRef = useRef<number | null>(null);
  // Cupom: a configuração vem em paralelo com o chat. Ref e não state para não
  // re-renderizar o fluxo de quem está com a chave desligada.
  const referralConfigRef = useRef<boolean | null>(null);
  const referralConfigPromiseRef = useRef<Promise<boolean> | null>(null);
  const [couponEnabled, setCouponEnabled] = useState(false);
  const [couponOptions, setCouponOptions] = useState<OptionDef[]>([]);
  // Coach "digitando" (esperando a config ou a checagem do cupom). O ref trava
  // toques na hora; o state esconde as opções no próximo render.
  const [coachTyping, setCoachTyping] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Mesmo cache do useReferralsEnabled: o cadastro faz uma chamada só.
    const promise = loadReferralsEnabled();
    referralConfigPromiseRef.current = promise;
    promise.then((enabled) => {
      referralConfigRef.current = enabled;
      if (enabled) setCouponEnabled(true);
    });
  }, []);

  const currentStep = STEPS[currentStepIndex];
  const currentOptions: OptionDef[] | undefined = quiz
    ? BODY_TYPE_QUIZ[quiz.index]!.options
    : currentStep === 'coupon'
      ? couponOptions
      : OPTIONS[currentStep];

  function scrollToEnd() {
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100);
  }

  /**
   * `displayText` é o que aparece na bolha do usuário. Para as opções, é o
   * rótulo do card ("Mesomorfo", "Perder peso") — antes a bolha exibia o
   * código interno (`mesomorph`, `lose_weight`), e foi assim que a Apple viu
   * o onboarding nos prints da rejeição. O `value` continua sendo o que é
   * salvo e enviado ao backend.
   */
  function advanceWithAnswer(value: string, displayText: string = value) {
    // Este closure é de um passo que já foi respondido (toque duplo).
    if (currentStepIndex !== stepIndexRef.current || quizIndexRef.current !== null) return;
    if (busyRef.current) return;
    const step = STEPS[currentStepIndex];

    if (step === 'bodyType' && value === DISCOVER_BODY_TYPE) {
      startBodyTypeQuiz(displayText);
      return;
    }

    // Valida ANTES de consumir o passo: inválido, o Coach repergunta e o
    // usuário continua onde estava. Validar só no envio faria ele refazer todos.
    const check = validateStep(step, value);
    if (!check.ok) {
      // Cupom inválido: a saída "Seguir sem cupom" fica sempre à mão.
      // Com o cupom do link, "Usar X" continua à mão.
      if (step === 'coupon') {
        const linkCode = useReferralStore.getState().code;
        setCouponOptions(
          linkCode
            ? [{ value: linkCode, emoji: '🎟️', title: `Usar ${linkCode}`, description: '' }, SKIP_COUPON_OPTION]
            : [SKIP_COUPON_OPTION],
        );
      }
      retry(step, displayText, check.reason);
      return;
    }

    // Reenvio depois de uma falha no último passo: a resposta anterior já está
    // na conversa com o mesmo id. Substitui em vez de duplicar — id repetido
    // quebra o keyExtractor do FlatList e a bolha aparecia duas vezes.
    const nextMessages: ChatMessage[] = [
      ...messages.filter((m) => m.id !== `user-${step}`),
      { id: `user-${step}`, role: 'user', text: displayText === value ? check.value : displayText },
    ];
    if (step === 'coupon') commitCoupon(check.value, nextMessages);
    else commitAnswer(check.value, nextMessages);
  }

  /** Texto digitado num passo de opções: casa com um card ou repergunta. */
  function answerTypedOption(raw: string) {
    if (currentStepIndex !== stepIndexRef.current || quizIndexRef.current !== null) return;
    const step = STEPS[currentStepIndex];
    const option = matchOption(step, raw);
    if (!option) {
      retry(step, raw, RETRY_PICK_OPTION);
      return;
    }
    advanceWithAnswer(option.value, option.title);
  }

  /** O Coach repergunta; o usuário continua no mesmo passo. */
  function retry(step: Step, displayText: string, reason: string) {
    setMessages([
      ...messages,
      { id: `user-${step}-${retryCount}`, role: 'user', text: displayText },
      { id: `coach-retry-${step}-${retryCount}`, role: 'coach', text: reason },
    ]);
    setRetryCount((n) => n + 1);
    setInputText('');
    scrollToEnd();
  }

  /** Vai para o passo `index` (state e trava juntos). */
  function goToStep(index: number) {
    stepIndexRef.current = index;
    setCurrentStepIndex(index);
    setInputText('');
    scrollToEnd();
  }

  /**
   * Grava a resposta do passo atual e faz a próxima pergunta ainda sem
   * resposta (ou envia). "Sem resposta" e não "a seguinte": depois que a rede
   * de segurança repergunta um passo lá atrás, os outros já estão respondidos.
   */
  function commitAnswer(value: string, nextMessages: ChatMessage[]) {
    const step = STEPS[currentStepIndex];
    const newAnswers = { ...answers, [step]: value };
    setAnswers(newAnswers);

    // O cupom fica para depois da rede de segurança (askCouponOrSubmit).
    const nextIndex = STEPS.findIndex(
      (s, i) => i > currentStepIndex && s !== 'coupon' && newAnswers[s] === undefined,
    );
    if (nextIndex !== -1) {
      const nextStep = STEPS[nextIndex];
      setMessages([
        ...nextMessages,
        { id: `coach-${nextStep}`, role: 'coach', text: QUESTIONS[nextStep] },
      ]);
      goToStep(nextIndex);
      return;
    }

    // Rede de segurança: nunca envia o que o backend recusa. Com resposta
    // faltando ou inválida, repergunta aquele passo em vez de prender o
    // usuário num "não foi possível salvar" sem saída.
    const invalid = findInvalidStep(newAnswers);
    if (invalid) {
      const kept = { ...newAnswers };
      delete kept[invalid];
      setAnswers(kept);
      setMessages([
        ...nextMessages,
        { id: `coach-reask-${invalid}-${retryCount}`, role: 'coach', text: QUESTIONS[invalid] },
      ]);
      setRetryCount((n) => n + 1);
      goToStep(STEPS.indexOf(invalid));
      return;
    }

    if (newAnswers.coupon === undefined) {
      askCouponOrSubmit(newAnswers, nextMessages);
      return;
    }

    setMessages(nextMessages);
    submitProfile(newAnswers);
  }

  /**
   * Fim dos passos do perfil: com a chave do cupom ligada pergunta o cupom,
   * desligada envia como sempre. Se a config ainda não chegou, o Coach fica
   * "digitando" até ela responder (loadReferralsEnabled() nunca lança).
   */
  function askCouponOrSubmit(newAnswers: Partial<Record<Step, string>>, nextMessages: ChatMessage[]) {
    const proceed = (enabled: boolean) => {
      if (!enabled) {
        setMessages(nextMessages);
        submitProfile(newAnswers);
        return;
      }
      // Lido agora, não ao montar: o link ou a hidratação podem chegar depois.
      const question = couponQuestion(useReferralStore.getState().code);
      setCouponOptions(question.options);
      setMessages([...nextMessages, { id: 'coach-coupon', role: 'coach', text: question.text }]);
      goToStep(STEPS.indexOf('coupon'));
    };

    const known = referralConfigRef.current;
    if (known !== null) {
      proceed(known);
      return;
    }
    busyRef.current = true;
    setCoachTyping(true);
    setMessages(nextMessages);
    scrollToEnd();
    (referralConfigPromiseRef.current ?? loadReferralsEnabled()).then((loaded) => {
      busyRef.current = false;
      setCoachTyping(false);
      proceed(loaded);
    });
  }

  /**
   * Resposta do passo do cupom. Vazio é "sem cupom" e apaga o código pendente
   * do link. Com código, confere no servidor antes de seguir; recusado, o Coach
   * explica e oferece "Seguir sem cupom". Sem rede (ou erro do servidor) segue
   * com o código: o resgate decide e nunca trava o cadastro.
   */
  async function commitCoupon(code: string, nextMessages: ChatMessage[]) {
    if (!code) {
      useReferralStore.getState().setCode(null);
      commitAnswer('', nextMessages);
      return;
    }

    busyRef.current = true;
    setCoachTyping(true);
    setMessages(nextMessages);
    setInputText('');
    scrollToEnd();

    let accepted = code;
    try {
      accepted = (await referralsService.check(code)).code;
    } catch (error) {
      const status = errorStatus(error);
      const reason =
        status === 429 || COUPON_REFUSED_STATUSES.includes(status ?? 0) ? referralErrorMessage(error) : null;
      if (reason) {
        busyRef.current = false;
        setCoachTyping(false);
        setCouponOptions([SKIP_COUPON_OPTION]);
        // A bolha recusada ganha id próprio: a próxima resposta usa `user-coupon`.
        setMessages([
          ...nextMessages.map((m) => (m.id === 'user-coupon' ? { ...m, id: `user-coupon-${retryCount}` } : m)),
          { id: `coach-retry-coupon-${retryCount}`, role: 'coach', text: reason + COUPON_REFUSAL_SUFFIX },
        ]);
        setRetryCount((n) => n + 1);
        scrollToEnd();
        return;
      }
    }

    busyRef.current = false;
    setCoachTyping(false);
    commitAnswer(accepted, nextMessages);
  }

  /**
   * Quiz local e determinístico, apresentado pelo mentor nas bolhas do chat:
   * instantâneo, funciona sem rede e sem custo de IA (o onboarding nem tem
   * token definitivo ainda).
   */
  function startBodyTypeQuiz(displayText: string) {
    setMessages([
      ...messages,
      { id: 'user-bodyType-discover', role: 'user', text: displayText },
      { id: 'coach-quiz-intro', role: 'coach', text: 'Vamos descobrir juntos! 3 perguntas rápidas.' },
      { id: 'coach-quiz-0', role: 'coach', text: BODY_TYPE_QUIZ[0]!.question },
    ]);
    quizIndexRef.current = 0;
    setQuiz({ index: 0, answers: [] });
    setInputText('');
    scrollToEnd();
  }

  function answerBodyTypeQuiz(value: BodyTypeKey, title: string) {
    // Toque duplo: o segundo toque é de uma pergunta que já foi respondida.
    if (!quiz || quizIndexRef.current !== quiz.index) return;
    const quizAnswers = [...quiz.answers, value];
    const withAnswer: ChatMessage[] = [
      ...messages,
      { id: `user-quiz-${quiz.index}`, role: 'user', text: title },
    ];

    const nextIndex = quiz.index + 1;
    if (nextIndex < BODY_TYPE_QUIZ.length) {
      setMessages([
        ...withAnswer,
        { id: `coach-quiz-${nextIndex}`, role: 'coach', text: BODY_TYPE_QUIZ[nextIndex]!.question },
      ]);
      quizIndexRef.current = nextIndex;
      setQuiz({ index: nextIndex, answers: quizAnswers });
      scrollToEnd();
      return;
    }

    const result = scoreBodyType(quizAnswers);
    quizIndexRef.current = null;
    setQuiz(null);
    // A resposta do usuário já está nas bolhas do quiz: o mentor anuncia o
    // resultado e segue direto para a próxima pergunta.
    commitAnswer(result, [
      ...withAnswer,
      {
        id: 'coach-quiz-result',
        role: 'coach',
        text: `Pelo que você me contou, seu biotipo é ${BODY_TYPE_LABELS[result]}.`,
      },
    ]);
  }

  /**
   * A sessão acabou no meio do envio (401 com refresh recusado → clearToken).
   * Nada troca a tela sozinho: o cadastro ficava parado sem sessão. Avisa e
   * volta ao login do stack de auth (o cupom do link segue a regra do store).
   */
  function sessionExpired(profileSaved: boolean) {
    showAlert('Sessão expirada', profileSaved ? SESSION_EXPIRED_SAVED : SESSION_EXPIRED);
    navigation.reset({ index: 1, routes: [{ name: 'Welcome' }, { name: 'Login' }] });
  }

  async function submitProfile(finalAnswers: Partial<Record<Step, string>>) {
    // As opções somem via `!submitting`, mas isso depende do re-render — um
    // toque duplo real dispara duas chamadas.
    if (submitting) return;
    setSubmitting(true);
    let sessionOwner: string | null = null;
    try {
      const payload: ProfileSetupPayload = {
        name: finalAnswers.name ?? user?.name ?? '',
        // Biotipo é o único opcional: fora dos valores aceitos, vai 'unknown'.
        bodyType: OPTIONS.bodyType!.some(
          (o) => o.value === finalAnswers.bodyType && o.value !== DISCOVER_BODY_TYPE,
        )
          ? (finalAnswers.bodyType as ProfileSetupPayload['bodyType'])
          : 'unknown',
        heightCm: Number(finalAnswers.height ?? 0),
        weightKg: Number(finalAnswers.weight ?? 0),
        goal: finalAnswers.goal ?? '',
        coachPersonality: (finalAnswers.personality as ProfileSetupPayload['coachPersonality']) ?? 'motivational',
        coachGender: (finalAnswers.gender as ProfileSetupPayload['coachGender']) ?? 'neutral',
        sex: finalAnswers.sex as ProfileSetupPayload['sex'],
        age: Number(finalAnswers.age),
        activityLevel: finalAnswers.activity as ProfileSetupPayload['activityLevel'],
      };
      // Dono da sessão no início do envio: depois de cada await, só segue se
      // a sessão ainda for dele (o interceptor pode tê-la encerrado num 401).
      const ownerId = currentSessionUserId();
      if (!ownerId) {
        sessionExpired(false);
        return;
      }
      sessionOwner = ownerId;
      const sessionAlive = () => currentSessionUserId() === ownerId;

      // O interceptor autentica esta chamada com pendingAuth.token.
      await authService.profileSetup(payload);
      if (!sessionAlive()) {
        sessionExpired(true);
        return;
      }
      setProfilePreferences({
        goal: (finalAnswers.goal as 'lose_weight' | 'gain_muscle' | 'maintain' | 'health') ?? null,
        coachPersonality: (finalAnswers.personality as 'motivational' | 'direct' | 'empathetic' | 'scientific') ?? null,
      });

      // Antes do setToken: o resgate usa o mesmo `api`, ainda autenticado por
      // pendingAuth.token, e o servidor só aceita depois do perfil salvo.
      // redeemCoupon não lança.
      if (finalAnswers.coupon) {
        await redeemCoupon(finalAnswers.coupon, ownerId, sessionAlive);
        if (!sessionAlive()) {
          sessionExpired(true);
          return;
        }
      }

      // Autentica só DEPOIS do perfil salvo: setToken troca a árvore de
      // navegação na hora, e o dashboard busca as metas ao montar. Antes,
      // ele montava com o request em voo (metas zeradas) e uma falha aqui
      // deixava a conta autenticada sem altura/peso/objetivo.
      // Sempre os tokens ATUAIS: um refresh durante o envio troca pendingAuth,
      // e os capturados no render já foram substituídos no servidor.
      const current = useAuthStore.getState().pendingAuth;
      if (current) {
        setToken(current.token, current.user, current.refreshToken);
      }

      // R6: esta tela também recebe quem JÁ tem sessão e só não terminou o
      // perfil (voltou pelo gate do RootNavigator). Nesse caso não há
      // pendingAuth e o setToken acima não roda — é esta linha que destrava a
      // troca de árvore.
      setProfileComplete(true);
    } catch (error) {
      // Segue no onboarding: tocar de novo na última opção reenvia.
      // A mensagem do backend era descartada — o usuário via "tente novamente"
      // sem saber o que corrigir, e repetia o mesmo erro.
      // 401 que encerrou a sessão: "tente de novo" não adianta, volta ao login.
      if (sessionOwner && currentSessionUserId() !== sessionOwner) {
        sessionExpired(false);
        return;
      }
      // showAlert: Alert.alert é no-op na web e o erro sumia no navegador.
      showAlert('Erro', describeSubmitError(error));
    } finally {
      // Depois do reset para o login a tela já desmontou.
      if (mountedRef.current) setSubmitting(false);
    }
  }

  function handleSend() {
    if (!inputText.trim()) return;
    if (OPTIONS[currentStep]) answerTypedOption(inputText.trim());
    else advanceWithAnswer(inputText.trim());
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      // N3: no Android o manifest já usa windowSoftInputMode=adjustResize, que
      // encolhe a janela quando o teclado sobe. Com behavior='height' o
      // KeyboardAvoidingView encolhia DE NOVO por cima disso, e em tela pequena
      // o conteúdo saltava e o botão de avançar podia sumir. As outras quatro
      // telas do app já usavam `undefined` — esta era o ponto fora da curva.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <OnboardingProgressBar
        current={currentStepIndex + 1}
        total={couponEnabled ? STEPS.length : BASE_STEP_COUNT}
      />

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.chatContent}
        renderItem={({ item }) => (
          <OnboardingChatBubble message={item.text} role={item.role} />
        )}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        ListFooterComponent={coachTyping ? <TypingIndicator /> : null}
      />

      {currentOptions && !submitting && !coachTyping && (
        <View style={styles.options}>
          {currentOptions.map((opt) => (
            <OnboardingOptionCard
              key={opt.value}
              emoji={opt.emoji}
              title={opt.title}
              description={opt.description}
              selected={!quiz && answers[currentStep] === opt.value}
              onPress={() =>
                quiz
                  ? answerBodyTypeQuiz(opt.value as BodyTypeKey, opt.title)
                  : advanceWithAnswer(opt.value, opt.title)
              }
            />
          ))}
        </View>
      )}

      {/* No quiz a resposta é só por card: texto livre não tem como pontuar. */}
      {!quiz && (
        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            placeholder="Digite aqui..."
            placeholderTextColor={colors.textDisabled}
            value={inputText}
            onChangeText={setInputText}
            onSubmitEditing={handleSend}
            returnKeyType="send"
            editable={!submitting && !coachTyping}
            // Reduz a entrada ruim na origem. NÃO substitui validateStep: o
            // teclado numérico do Android tem vírgula.
            keyboardType={
              currentStep === 'age' || currentStep === 'height' || currentStep === 'weight'
                ? 'numeric'
                : 'default'
            }
          />
          <TouchableOpacity
            style={[styles.sendBtn, (!inputText.trim() || submitting || coachTyping) && styles.sendBtnDisabled]}
            onPress={handleSend}
            disabled={!inputText.trim() || submitting || coachTyping}
            testID="send-btn"
          >
            <Text color={colors.white}>↑</Text>
          </TouchableOpacity>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  chatContent: { ...screenShellStyle, padding: spacing.lg },
  options: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  inputRow: {
    flexDirection: 'row',
    padding: spacing.md,
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 20,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    fontFamily: typography.fontFamily.regular,
    fontSize: typography.fontSize.base,
    color: colors.textPrimary,
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: { backgroundColor: colors.border },
});
