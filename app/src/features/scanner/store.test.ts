import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';
import { useScannerStore } from './store';

jest.mock('@shared/utils/show-alert', () => ({ showAlert: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { showAlert } = require('@shared/utils/show-alert');

jest.mock('@shared/services/scanner.service', () => ({
  scannerService: { analyzePhoto: jest.fn(), analyzePhotoGuest: jest.fn() },
}));
jest.mock('@shared/services/food-log.service', () => ({
  foodLogService: { addMeal: jest.fn() },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { scannerService } = require('@shared/services/scanner.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { foodLogService } = require('@shared/services/food-log.service');

const item = (id: string) => ({
  id,
  name: 'Arroz',
  calories: 200,
  protein: 4,
  carbs: 44,
  fat: 1,
  confidence: 0.9,
});

describe('useScannerStore', () => {
  beforeEach(() => {
    useScannerStore.setState({ image: null, items: [], isAnalyzing: false, error: null });
    jest.clearAllMocks();
  });

  it('analyze popula items', async () => {
    scannerService.analyzePhoto.mockResolvedValue({
      items: [item('1'), item('2')],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    const { result } = renderHook(() => useScannerStore());
    await act(() => result.current.analyze('data:image/jpeg;base64,AAA'));
    expect(result.current.items).toHaveLength(2);
    expect(result.current.isAnalyzing).toBe(false);
  });

  it('analyze em modo convidado usa o endpoint sem conta', async () => {
    scannerService.analyzePhotoGuest.mockResolvedValue({ items: [item('1')] });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA', { guest: true });
    expect(scannerService.analyzePhotoGuest).toHaveBeenCalled();
    expect(scannerService.analyzePhoto).not.toHaveBeenCalled();
    expect(useScannerStore.getState().items).toHaveLength(1);
  });

  it('convidado no limite (429) recebe convite para criar conta', async () => {
    scannerService.analyzePhotoGuest.mockRejectedValue({
      response: { status: 429, data: { error: 'TOO_MANY_REQUESTS' } },
    });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA', { guest: true });
    expect(useScannerStore.getState().error).toContain('Crie uma conta');
  });

  it('confirm envia a fibra do item ao diário', async () => {
    foodLogService.addMeal.mockResolvedValue({ id: 'meal' });
    useScannerStore.setState({ items: [{ ...item('1'), fiber: 6 }] });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledWith(
      expect.objectContaining({ fiber: 6 }),
      expect.anything(),
    );
  });

  it('updateItem edita campos', () => {
    useScannerStore.setState({ items: [item('1')] });
    useScannerStore.getState().updateItem('1', { calories: 250 });
    expect(useScannerStore.getState().items[0].calories).toBe(250);
  });

  it('removeItem remove pelo id', () => {
    useScannerStore.setState({ items: [item('1'), item('2')] });
    useScannerStore.getState().removeItem('1');
    expect(useScannerStore.getState().items.map((i) => i.id)).toEqual(['2']);
  });

  it('restoreItem devolve o item removido à mesma posição, uma vez só', () => {
    useScannerStore.setState({ items: [item('1'), item('2'), item('3')] });
    const removed = useScannerStore.getState().items[1];
    useScannerStore.getState().removeItem('2');
    useScannerStore.getState().restoreItem(removed, 1);
    useScannerStore.getState().restoreItem(removed, 1);
    expect(useScannerStore.getState().items.map((i) => i.id)).toEqual(['1', '2', '3']);
  });

  it('restoreItem com peso inválido volta a bloquear o salvamento', () => {
    useScannerStore.setState({ items: [item('1')], invalidWeightIds: [] });
    useScannerStore.getState().restoreItem({ ...item('2'), weightGrams: 0 }, 5);
    expect(useScannerStore.getState().items.map((i) => i.id)).toEqual(['1', '2']);
    expect(useScannerStore.getState().invalidWeightIds).toEqual(['2']);
    useScannerStore.setState({ invalidWeightIds: [] });
  });

  it('addManualItem adiciona item em branco', () => {
    useScannerStore.getState().addManualItem();
    expect(useScannerStore.getState().items).toHaveLength(1);
    expect(useScannerStore.getState().items[0].name).toBe('');
  });

  it('confirm chama addMeal por item válido e reseta', async () => {
    foodLogService.addMeal.mockResolvedValue({});
    useScannerStore.setState({ items: [item('1'), item('2')] });
    const { result } = renderHook(() => useScannerStore());
    await act(() => result.current.confirm());
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(2);
    expect(result.current.items).toEqual([]);
  });

  it('clear zera o estado', () => {
    useScannerStore.setState({ items: [item('1')], image: 'x' });
    useScannerStore.getState().clear();
    expect(useScannerStore.getState().items).toEqual([]);
    expect(useScannerStore.getState().image).toBeNull();
  });

  it('confirmar sem nenhum item nomeado não fecha como se tivesse salvo (M7)', async () => {
    // A IA não identificou nada, o usuário adicionou um item e esqueceu o nome:
    // o modal fechava sem erro e sem registrar, e ele acreditava ter salvo.
    useScannerStore.setState({
      image: 'data:image/jpeg;base64,AAA',
      items: [{ ...item('1'), name: '   ' }],
      isAnalyzing: false,
      error: null,
    });
    const { result } = renderHook(() => useScannerStore());

    await act(async () => {
      await expect(result.current.confirm()).rejects.toThrow('SCAN_CONFIRM_EMPTY');
    });

    expect(showAlert).toHaveBeenCalled();
    expect(foodLogService.addMeal).not.toHaveBeenCalled();
    // O estado NÃO é resetado: o usuário continua na tela para nomear o item.
    expect(useScannerStore.getState().items).toHaveLength(1);
  });
});
describe('scanner request generations', () => {
  it('a reset followed by another scan ignores the older result', async () => {
    let resolveOld!: (value: {
      items: ReturnType<typeof item>[];
      acknowledge: () => Promise<void>;
    }) => void;
    scannerService.analyzePhoto.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const old = useScannerStore.getState().analyze('old-photo');
    useScannerStore.getState().reset();
    scannerService.analyzePhoto.mockResolvedValueOnce({
      items: [item('new')],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await useScannerStore.getState().analyze('new-photo');
    resolveOld({
      items: [item('old')],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await old;
    expect(useScannerStore.getState().image).toBe('new-photo');
    expect(useScannerStore.getState().items[0].id).toBe('new');
  });
});

describe('confirm e troca de sessão/tentativa (D01)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useAuthStore } = require('@features/auth/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useFoodLogStore } = require('@features/food-log/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { todayString } = require('@shared/utils/date');
  const named = (id: string, name: string) => ({ ...item(id), name });
  const meal = (id: string, name: string) => ({
    id,
    name,
    calories: 200,
    protein: 4,
    carbs: 44,
    fat: 1,
    loggedAt: new Date().toISOString(),
    mealType: 'other',
  });
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const diary = () => useFoodLogStore.getState().mealsByDate[todayString()] ?? [];

  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.getState().clearToken();
    useAuthStore.setState({
      isAuthenticated: true,
      user: { id: 'old-user', name: 'Old', email: 'old@example.test' },
    });
    useScannerStore.setState({ image: null, items: [], isAnalyzing: false, error: null });
  });

  it('confirmação antiga não entra no diário da conta seguinte nem apaga o scan dela', async () => {
    const save = deferred();
    foodLogService.addMeal.mockReturnValueOnce(save.promise);
    useScannerStore.setState({ items: [named('old-scan', 'Private meal of account A')] });
    const saving = useScannerStore.getState().confirm();
    useAuthStore.getState().clearToken();
    useAuthStore.setState({
      isAuthenticated: true,
      user: { id: 'new-user', name: 'New', email: 'new@example.test' },
    });
    useScannerStore.setState({
      image: 'new-account-image',
      items: [named('new-scan', 'Unsaved scan of account B')],
    });
    save.resolve(meal('old-meal', 'Private meal of account A'));
    await expect(saving).rejects.toThrow('SCAN_CONFIRM_STALE');
    expect(diary()).toEqual([]);
    expect(useScannerStore.getState().items.map((entry) => entry.id)).toEqual(['new-scan']);
    expect(useScannerStore.getState().image).toBe('new-account-image');
    expect(showAlert).not.toHaveBeenCalled();
  });

  it('mesma conta, nova análise durante o salvamento: refeição entra no diário e o novo scan fica intacto', async () => {
    const save = deferred();
    foodLogService.addMeal.mockReturnValueOnce(save.promise);
    useScannerStore.setState({ items: [named('first', 'Primeiro')] });
    const saving = useScannerStore.getState().confirm();
    useScannerStore.getState().reset();
    useScannerStore.setState({ image: 'segunda', items: [named('second', 'Segundo')] });
    save.resolve(meal('first-meal', 'Primeiro'));
    await expect(saving).rejects.toThrow('SCAN_CONFIRM_STALE');
    expect(diary().map((entry: { id: string }) => entry.id)).toEqual(['first-meal']);
    expect(useScannerStore.getState().items.map((entry) => entry.id)).toEqual(['second']);
    expect(useScannerStore.getState().image).toBe('segunda');
    expect(showAlert).not.toHaveBeenCalled();
  });

  it('falha parcial depois da troca de conta não mostra alerta', async () => {
    const save = deferred();
    foodLogService.addMeal.mockReturnValueOnce(save.promise);
    useScannerStore.setState({ items: [named('old-scan', 'Privada')] });
    const saving = useScannerStore.getState().confirm();
    useAuthStore.getState().clearToken();
    save.reject(new Error('network'));
    await expect(saving).rejects.toThrow('SCAN_CONFIRM_STALE');
    expect(showAlert).not.toHaveBeenCalled();
  });

  it('confirm vincula cada salvamento ao dono atual', async () => {
    foodLogService.addMeal.mockResolvedValue(meal('m', 'Arroz'));
    useScannerStore.setState({ items: [item('1')] });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Arroz' }),
      expect.objectContaining({ userId: 'old-user' }),
    );
  });
});

describe('porções do scanner até a escrita no diário', () => {
  beforeEach(() => {
    useScannerStore.getState().reset();
    jest.clearAllMocks();
    foodLogService.addMeal.mockResolvedValue({ id: 'saved' });
  });
  it('revisa gramas e envia nutrientes proporcionais de cada alimento', async () => {
    useScannerStore.setState({
      items: [
        { ...item('arroz'), weightGrams: 200, calories: 260, fiber: 2 },
        {
          ...item('frango'),
          name: 'Frango',
          weightGrams: 200,
          calories: 330,
          protein: 62,
          carbs: 0,
          fat: 7,
          fiber: 0,
        },
      ],
    });
    useScannerStore.getState().updateItem('arroz', { weightGrams: 100 });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        name: 'Arroz',
        weightGrams: 100,
        calories: 130,
        protein: 2,
        carbs: 22,
        fiber: 1,
      }),
      expect.anything(),
    );
    expect(foodLogService.addMeal).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: 'Frango', weightGrams: 200, calories: 330, protein: 62 }),
      expect.anything(),
    );
  });
  it('C1: panela de 6 kg corrigida para 600 g salva as kcal de 600 g', async () => {
    useScannerStore.setState({
      items: [{ ...item('pot'), weightGrams: 6000, calories: 2230, protein: 90, carbs: 400 }],
    });
    useScannerStore.getState().updateItem('pot', { weightGrams: 600 });
    expect(useScannerStore.getState().items[0].calories).toBeCloseTo(223);
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledWith(
      expect.objectContaining({ weightGrams: 600, calories: 223, protein: 9, carbs: 40 }),
      expect.anything(),
    );
  });
  it('peso inválido bloqueia confirmação e sua correção usa a última base válida', async () => {
    useScannerStore.setState({ items: [{ ...item('rice'), weightGrams: 200 }] });
    useScannerStore.getState().updateItem('rice', { weightGrams: 0 });
    await expect(useScannerStore.getState().confirm()).rejects.toThrow(
      'SCAN_CONFIRM_INVALID_WEIGHT',
    );
    expect(foodLogService.addMeal).not.toHaveBeenCalled();
    useScannerStore.getState().updateItem('rice', { weightGrams: 100 });
    expect(useScannerStore.getState().items[0].calories).toBe(100);
    expect(useScannerStore.getState().invalidWeightIds).toEqual([]);
    await expect(useScannerStore.getState().confirm()).resolves.toBeUndefined();
  });
  it('falha parcial conserva peso revisado e retry não duplica alimento salvo', async () => {
    useScannerStore.setState({
      items: [
        { ...item('1'), weightGrams: 100 },
        { ...item('2'), weightGrams: 250 },
      ],
    });
    foodLogService.addMeal
      .mockResolvedValueOnce({ id: 'saved-1' })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(useScannerStore.getState().confirm()).rejects.toThrow('SCAN_CONFIRM_PARTIAL');
    expect(useScannerStore.getState().items).toMatchObject([{ id: '2', weightGrams: 250 }]);
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(3);
    expect(foodLogService.addMeal.mock.calls[2][0].weightGrams).toBe(250);
  });
  it('item com valores impossíveis bloqueia a confirmação com mensagem clara, sem chamar o servidor', async () => {
    foodLogService.addMeal.mockClear();
    useScannerStore.setState({ items: [{ ...item('rice'), calories: 12000 }] });
    await expect(useScannerStore.getState().confirm()).rejects.toThrow(
      'SCAN_CONFIRM_INVALID_VALUES',
    );
    expect(foodLogService.addMeal).not.toHaveBeenCalled();
    expect(showAlert).toHaveBeenCalledWith('Confira os valores', expect.stringContaining('Arroz'));
  });
});

describe('confirm em andamento (C5)', () => {
  beforeEach(() => {
    useScannerStore.getState().reset();
    jest.clearAllMocks();
  });
  const slowSave = () => {
    const pending: Array<() => void> = [];
    foodLogService.addMeal.mockImplementation(
      () => new Promise((resolve) => pending.push(() => resolve({ id: 'm' }))),
    );
    return () => pending.splice(0).forEach((done) => done());
  };

  it('duas chamadas no mesmo tick salvam cada item uma vez e devolvem a mesma promise', async () => {
    const finish = slowSave();
    useScannerStore.setState({ items: [item('1'), { ...item('2'), name: 'Feijão' }] });
    const first = useScannerStore.getState().confirm();
    const second = useScannerStore.getState().confirm();
    expect(second).toBe(first);
    finish();
    await Promise.all([first, second]);
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(2);
    expect(useScannerStore.getState().items).toEqual([]);
  });

  it('terminado o salvamento, um novo confirm salva de novo', async () => {
    foodLogService.addMeal.mockRejectedValueOnce(new Error('offline'));
    useScannerStore.setState({ items: [item('1')] });
    await expect(useScannerStore.getState().confirm()).rejects.toThrow('SCAN_CONFIRM_PARTIAL');
    foodLogService.addMeal.mockResolvedValueOnce({ id: 'm' });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(2);
  });

  it('nova análise durante o salvamento não reaproveita o confirm antigo', async () => {
    const finish = slowSave();
    useScannerStore.setState({ items: [item('1')] });
    const old = useScannerStore.getState().confirm();
    useScannerStore.getState().reset();
    useScannerStore.setState({ items: [item('2')] });
    const fresh = useScannerStore.getState().confirm();
    expect(fresh).not.toBe(old);
    finish();
    await expect(old).rejects.toThrow('SCAN_CONFIRM_STALE');
    await fresh;
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(2);
  });
});

describe('dúvida de alimento na revisão (05/11, S2/S3)', () => {
  const pork = {
    id: 'p1',
    name: 'Carne suína grelhada',
    weightGrams: 180,
    calories: 420,
    protein: 38,
    carbs: 0,
    fat: 29,
    fiber: 0,
    confidence: 0.45,
    alternatives: [
      { name: 'Salmão grelhado', calories: 376, protein: 40, carbs: 0, fat: 24, fiber: 0 },
      { name: 'Truta', calories: 300, protein: 42, carbs: 0, fat: 14, fiber: 0 },
    ],
  };

  beforeEach(async () => {
    useScannerStore.setState({ image: null, items: [], isAnalyzing: false, error: null });
    jest.clearAllMocks();
    scannerService.analyzePhoto.mockResolvedValue({
      items: [pork],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA');
  });

  const current = () => useScannerStore.getState().items[0];

  it('escolher a alternativa troca nome e valores; o anterior vira alternativa', () => {
    useScannerStore.getState().chooseAlternative('p1', 0);
    expect(current()).toMatchObject({
      name: 'Salmão grelhado',
      calories: 376,
      protein: 40,
      fat: 24,
      weightGrams: 180,
      valuesFrom: 'Salmão grelhado',
    });
    expect(current().alternatives?.map((a) => a.name)).toEqual(['Carne suína grelhada', 'Truta']);
    useScannerStore.getState().chooseAlternative('p1', 0);
    expect(current()).toMatchObject({ name: 'Carne suína grelhada', calories: 420 });
  });

  it('com o peso alterado, a alternativa sai escalada', () => {
    useScannerStore.getState().updateItem('p1', { weightGrams: 90 });
    useScannerStore.getState().chooseAlternative('p1', 0);
    expect(current().calories).toBeCloseTo(188);
    expect(current().protein).toBeCloseTo(20);
    // Desfazer volta aos valores da carne para 90 g.
    useScannerStore.getState().chooseAlternative('p1', 0);
    expect(current().calories).toBeCloseTo(210);
  });

  it('renomear não muda valuesFrom; editar um valor muda', () => {
    useScannerStore.getState().updateItem('p1', { name: 'Salmão' });
    expect(current().valuesFrom).toBe('Carne suína grelhada');
    useScannerStore.getState().updateItem('p1', { calories: 370 });
    expect(current().valuesFrom).toBe('Salmão');
  });

  it('confirm envia a dúvida só para itens da análise', async () => {
    foodLogService.addMeal.mockResolvedValue({ id: 'm1' });
    useScannerStore.getState().addManualItem();
    const manual = useScannerStore.getState().items[1];
    useScannerStore.getState().updateItem(manual.id, { name: 'Água', calories: 0 });
    await useScannerStore.getState().confirm();
    const payloads = foodLogService.addMeal.mock.calls.map((c: unknown[]) => c[0]);
    expect(payloads[0]).toMatchObject({
      scan: { confidence: 0.45, alternatives: ['Salmão grelhado', 'Truta'] },
    });
    expect(payloads[1]).not.toHaveProperty('scan');
  });

  it('C6: depois de escolher uma alternativa, a dúvida não vai para o diário', async () => {
    foodLogService.addMeal.mockResolvedValue({ id: 'm1' });
    useScannerStore.getState().chooseAlternative('p1', 0);
    await useScannerStore.getState().confirm();
    const payload = foodLogService.addMeal.mock.calls[0][0];
    expect(payload).toMatchObject({ name: 'Salmão grelhado', calories: 376 });
    expect(payload).not.toHaveProperty('scan');
  });

  it('C6: editar um valor resolve a dúvida; mudar só o nome ou o peso não', async () => {
    foodLogService.addMeal.mockResolvedValue({ id: 'm1' });
    useScannerStore.getState().updateItem('p1', { name: 'Carne suína' });
    useScannerStore.getState().updateItem('p1', { weightGrams: 90 });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal.mock.calls[0][0]).toHaveProperty('scan');

    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA');
    useScannerStore.getState().updateItem('p1', { protein: 40 });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal.mock.calls[1][0]).not.toHaveProperty('scan');
  });
});

describe('estimativa original da IA (medição de correção de porção)', () => {
  const analyzeWith = async (items: unknown[]) => {
    scannerService.analyzePhoto.mockResolvedValue({
      items,
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA');
  };
  const sent = () => foodLogService.addMeal.mock.calls.map((c: unknown[]) => c[0]);

  beforeEach(() => {
    useScannerStore.getState().reset();
    jest.clearAllMocks();
    foodLogService.addMeal.mockResolvedValue({ id: 'saved' });
  });

  it('loadAnalysis (análise recuperada) passa por fromAnalysis e limpa o estado', async () => {
    useScannerStore.setState({
      isAnalyzing: true,
      error: 'x',
      analysisErrorAction: 'retry',
      invalidWeightIds: ['z'],
    });
    useScannerStore.getState().loadAnalysis([{ ...item('a'), weightGrams: 200, calories: 300 }]);
    const [loaded] = useScannerStore.getState().items;
    expect(loaded).toMatchObject({
      fromScan: true,
      baseWeightGrams: 200,
      aiEstimate: { weightGrams: 200, calories: 300 },
      alternatives: [],
    });
    expect(useScannerStore.getState()).toMatchObject({
      isAnalyzing: false,
      error: null,
      analysisErrorAction: null,
      invalidWeightIds: [],
    });
    await useScannerStore.getState().confirm();
    expect(sent()[0]).toMatchObject({ aiEstimate: { weightGrams: 200, calories: 300 } });
  });

  it('confirmar envia aiEstimate com peso e kcal da análise mesmo após editar peso e kcal', async () => {
    await analyzeWith([{ ...item('a'), weightGrams: 200, calories: 300 }]);
    useScannerStore.getState().updateItem('a', { weightGrams: 300 });
    useScannerStore.getState().updateItem('a', { calories: 500 });
    await useScannerStore.getState().confirm();
    expect(sent()[0]).toMatchObject({ aiEstimate: { weightGrams: 200, calories: 300 } });
    expect(sent()[0]).not.toHaveProperty('scan');
  });

  it('alternativa escolhida mantém aiEstimate da análise', async () => {
    await analyzeWith([
      {
        ...item('a'),
        weightGrams: 180,
        calories: 420,
        alternatives: [{ name: 'Salmão', calories: 376, protein: 40, carbs: 0, fat: 24 }],
      },
    ]);
    useScannerStore.getState().chooseAlternative('a', 0);
    await useScannerStore.getState().confirm();
    expect(sent()[0]).toMatchObject({ aiEstimate: { weightGrams: 180, calories: 420 } });
  });

  it('item manual não envia aiEstimate', async () => {
    useScannerStore.getState().addManualItem();
    const manual = useScannerStore.getState().items[0];
    useScannerStore.getState().updateItem(manual.id, { name: 'Água', calories: 0 });
    await useScannerStore.getState().confirm();
    expect(sent()[0]).not.toHaveProperty('aiEstimate');
  });

  it('resultado legado sem weightGrams não envia aiEstimate', async () => {
    await analyzeWith([item('a')]);
    await useScannerStore.getState().confirm();
    expect(sent()[0]).not.toHaveProperty('aiEstimate');
  });

  it('estimativa fora dos limites do servidor não é enviada', async () => {
    await analyzeWith([
      { ...item('a'), weightGrams: 200, calories: 150000 },
      { ...item('b'), weightGrams: 200000, calories: 300 },
    ]);
    // A confirmação já bloqueia valores impossíveis; o usuário os corrige e o salvamento segue.
    useScannerStore.getState().updateItem('a', { calories: 300 });
    useScannerStore.getState().updateItem('b', { weightGrams: 200 });
    await useScannerStore.getState().confirm();
    expect(foodLogService.addMeal).toHaveBeenCalledTimes(2);
    sent().forEach((p: object) => expect(p).not.toHaveProperty('aiEstimate'));
  });
});

describe('campos da tabela ao trocar de alimento', () => {
  const tableItem = {
    id: 't1',
    name: 'Arroz cozido',
    calories: 128,
    protein: 2.5,
    carbs: 28,
    fat: 0.2,
    fiber: 1.6,
    weightGrams: 100,
    confidence: 0.9,
    nutritionSource: 'table' as const,
    householdMeasure: { label: 'colher de servir', grams: 45 },
    alternatives: [
      { name: 'Macarrão cozido', calories: 150, protein: 5, carbs: 30, fat: 1, fiber: 1 },
    ],
  };
  const current = () => useScannerStore.getState().items[0];

  beforeEach(async () => {
    useScannerStore.setState({ image: null, items: [], isAnalyzing: false, error: null });
    jest.clearAllMocks();
    scannerService.analyzePhoto.mockResolvedValue({
      items: [tableItem],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA');
  });

  it('escolher alternativa remove a medida caseira e marca origem ai', () => {
    const before = current().aiEstimate;
    useScannerStore.getState().chooseAlternative('t1', 0);
    expect(current().nutritionSource).toBe('ai');
    expect(current().householdMeasure).toBeUndefined();
    expect(current().aiEstimate).toEqual(before);
  });

  it('renomear o item remove a medida caseira', () => {
    const before = current().aiEstimate;
    useScannerStore.getState().updateItem('t1', { name: 'Feijão cozido' });
    expect(current().nutritionSource).toBe('ai');
    expect(current().householdMeasure).toBeUndefined();
    expect(current().aiEstimate).toEqual(before);
  });

  it('ajustar o peso mantém a medida caseira e a origem tabela', () => {
    useScannerStore.getState().updateItem('t1', { weightGrams: 150 });
    expect(current().nutritionSource).toBe('table');
    expect(current().householdMeasure).toEqual({ label: 'colher de servir', grams: 45 });
  });

  it('renomear item sem origem não cria nutritionSource', () => {
    useScannerStore.setState({
      items: [{ ...current(), nutritionSource: undefined, householdMeasure: undefined }],
    });
    useScannerStore.getState().updateItem('t1', { name: 'Feijão cozido' });
    expect(current().nutritionSource).toBeUndefined();
  });
});

describe('medida caseira ao voltar para o alimento reconhecido', () => {
  const tableItem = {
    id: 't1',
    name: 'Arroz cozido',
    calories: 128,
    protein: 2.5,
    carbs: 28,
    fat: 0.2,
    fiber: 1.6,
    weightGrams: 100,
    confidence: 0.9,
    nutritionSource: 'table' as const,
    householdMeasure: { label: 'colher de servir', grams: 45 },
    alternatives: [
      { name: 'Macarrão cozido', calories: 150, protein: 5, carbs: 30, fat: 1, fiber: 1 },
    ],
  };
  const current = () => useScannerStore.getState().items[0];
  beforeEach(async () => {
    useScannerStore.setState({ image: null, items: [], isAnalyzing: false, error: null });
    scannerService.analyzePhoto.mockResolvedValue({
      items: [tableItem],
      acknowledge: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });
    await useScannerStore.getState().analyze('data:image/jpeg;base64,AAA');
  });

  it('corrigir digitação no nome (apaga e redigita a última letra) mantém a medida', () => {
    useScannerStore.getState().updateItem('t1', { name: 'Arroz cozid' });
    useScannerStore.getState().updateItem('t1', { name: 'Arroz cozido' });
    expect(current().name).toBe('Arroz cozido');
    expect(current().householdMeasure).toEqual({ label: 'colher de servir', grams: 45 });
  });

  it('trocar para a alternativa e voltar ao original restaura a medida', () => {
    useScannerStore.getState().chooseAlternative('t1', 0);
    useScannerStore.getState().chooseAlternative('t1', 0);
    expect(current().name).toBe('Arroz cozido');
    expect(current().householdMeasure).toEqual({ label: 'colher de servir', grams: 45 });
    expect(current().nutritionSource).toBe('table');
  });

  it('escolher a alternativa e digitar o nome original não restaura: os valores são da alternativa', () => {
    useScannerStore.getState().chooseAlternative('t1', 0);
    useScannerStore.getState().updateItem('t1', { name: 'Arroz cozido' });
    expect(current().householdMeasure).toBeUndefined();
    expect(current().nutritionSource).toBe('ai');
  });
});
