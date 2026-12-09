import { create } from 'zustand';
import { creditErrorMessage } from '@shared/services/credits.service';
import { useAuthStore } from '@features/auth/store';
import { scannerService } from '@shared/services/scanner.service';
import type { ScanAlternative, ScanItem } from '@shared/services/scanner.service';
import { foodLogService } from '@shared/services/food-log.service';
import { useFoodLogStore } from '@features/food-log/store';
import {
  isValidScanWeight,
  roundScanAmount,
  scaleScanPortion,
  scanItemProblem,
} from '@shared/utils/scan-portion';
import { todayString } from '@shared/utils/date';
import { showAlert } from '@shared/utils/show-alert';
import {
  captureSessionOwner,
  isCurrentOwner,
  type SessionOwner,
} from '@shared/services/session-owner';

interface ScannerState {
  image: string | null;
  items: ScanItem[];
  isAnalyzing: boolean;
  invalidWeightIds: string[];
  error: string | null;
  analysisErrorAction: 'retry' | 'retake' | null;

  analyze: (image: string, options?: { guest?: boolean }) => Promise<void>;
  /** Análise recuperada (operação pendente): mesmo tratamento de uma análise nova. */
  loadAnalysis: (items: ScanItem[]) => void;
  updateItem: (id: string, patch: Partial<ScanItem>) => void;
  /** 05/11: troca o item pela alternativa `index` (e guarda o atual para desfazer). */
  chooseAlternative: (id: string, index: number) => void;
  removeItem: (id: string) => void;
  /** Desfaz uma remoção: devolve o item à posição em que estava. */
  restoreItem: (item: ScanItem, index: number) => void;
  addManualItem: () => void;
  confirm: () => Promise<void>;
  cancelAnalyze: () => void;
  reset: () => void;
  clear: () => void;
}

const initialState: Pick<
  ScannerState,
  'image' | 'items' | 'invalidWeightIds' | 'isAnalyzing' | 'error' | 'analysisErrorAction'
> = {
  image: null,
  items: [],
  invalidWeightIds: [],
  isAnalyzing: false,
  error: null,
  analysisErrorAction: null,
};

const VALUE_KEYS = ['calories', 'protein', 'carbs', 'fat', 'fiber'] as const;

/** Limites que o servidor aceita em aiEstimate; fora deles o salvamento inteiro seria rejeitado. */
function originalEstimate(item: ScanItem): ScanItem['aiEstimate'] {
  const { weightGrams: w, calories: c } = item;
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 0.1 || w > 100000) return null;
  if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 100000) return null;
  return { weightGrams: w, calories: c };
}

/** Item recém-analisado: guarda o peso-base das alternativas e o dono dos valores. */
function fromAnalysis(item: ScanItem): ScanItem {
  return {
    ...item,
    alternatives: item.alternatives ?? [],
    baseWeightGrams: item.weightGrams ?? null,
    valuesFrom: item.name.trim(),
    fromScan: true,
    aiEstimate: originalEstimate(item),
    ...(item.nutritionSource && {
      tableOrigin: {
        name: item.name.trim(),
        nutritionSource: item.nutritionSource,
        ...(item.householdMeasure && { householdMeasure: item.householdMeasure }),
      },
    }),
  };
}

/**
 * Origem tabela e medida caseira pertencem ao alimento reconhecido: valem enquanto o
 * item tem o nome dele e os valores são dele (`valuesFrom`). Ao trocar de alimento somem;
 * ao voltar (desfazer a digitação ou escolher o original de novo) são restauradas.
 */
function syncTableFields(item: ScanItem): ScanItem {
  const origin = item.tableOrigin;
  const next = { ...item };
  delete next.householdMeasure;
  if (origin && item.name.trim() === origin.name && item.valuesFrom === origin.name) {
    return {
      ...next,
      nutritionSource: origin.nutritionSource,
      ...(origin.householdMeasure && { householdMeasure: origin.householdMeasure }),
    };
  }
  return next.nutritionSource ? { ...next, nutritionSource: 'ai' } : next;
}

/** Dúvida que vai para o diário (o servidor aceita até 2 nomes de 60 caracteres). */
function scanDoubt(item: ScanItem): { confidence: number; alternatives: string[] } {
  return {
    confidence: Math.min(1, Math.max(0, item.confidence)),
    alternatives: (item.alternatives ?? [])
      .map((a) => a.name.trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 2),
  };
}

let manualSeq = 0;
let analysisGeneration = 0;
let analysisController: AbortController | null = null;
let confirmInFlight: { promise: Promise<void>; owner: SessionOwner; attempt: number } | null = null;

export const useScannerStore = create<ScannerState>((set, get) => ({
  ...initialState,

  analyze: async (image, options) => {
    const guest = options?.guest === true;
    if (get().isAnalyzing) return;
    const generation = useAuthStore.getState().sessionGeneration;
    const request = ++analysisGeneration;
    const controller = new AbortController();
    analysisController = controller;
    set({ image, isAnalyzing: true, error: null, analysisErrorAction: null });
    try {
      const res = guest
        ? { ...(await scannerService.analyzePhotoGuest(image)), acknowledge: undefined }
        : await scannerService.analyzePhoto(image, controller.signal);
      if (
        generation !== useAuthStore.getState().sessionGeneration ||
        request !== analysisGeneration
      )
        return;
      set({ items: res.items.map(fromAnalysis), invalidWeightIds: [], isAnalyzing: false });
      void res.acknowledge?.();
    } catch (e) {
      if (
        generation !== useAuthStore.getState().sessionGeneration ||
        request !== analysisGeneration
      )
        return;
      // H5 da spec: 422 NOT_FOOD merece orientação, não erro genérico.
      const backendError = (e as { response?: { data?: { error?: string } } }).response?.data
        ?.error;
      const status = (e as { response?: { status?: number } }).response?.status;
      const creditError = creditErrorMessage(e);
      let analysisErrorAction: ScannerState['analysisErrorAction'] = null;
      if (!creditError && backendError === 'NOT_FOOD') analysisErrorAction = 'retake';
      if (!creditError && backendError === 'VISION_ERROR') analysisErrorAction = 'retry';
      set({
        isAnalyzing: false,
        analysisErrorAction,
        error:
          creditError ??
          (backendError === 'NOT_FOOD'
            ? 'Não identificamos comida nesta foto — tente outro ângulo ou mais luz.'
            : guest && status === 429
              ? 'Você atingiu o limite de análises sem conta. Crie uma conta para continuar.'
              : 'Não foi possível analisar a imagem.'),
      });
    }
  },

  loadAnalysis: (items) =>
    set({
      items: items.map(fromAnalysis),
      invalidWeightIds: [],
      isAnalyzing: false,
      error: null,
      analysisErrorAction: null,
    }),

  updateItem: (id, patch) =>
    set((s) => {
      if (!s.items.some((item) => item.id === id)) return {};
      if (patch.weightGrams != null && !isValidScanWeight(patch.weightGrams)) {
        // Mantém a última porção válida para poder corrigir o campo sem perder a base.
        return { invalidWeightIds: [...new Set([...s.invalidWeightIds, id])] };
      }
      return {
        invalidWeightIds:
          patch.weightGrams === undefined
            ? s.invalidWeightIds
            : s.invalidWeightIds.filter((value) => value !== id),
        items: s.items.map((item) => {
          if (item.id !== id) return item;
          const updated: ScanItem = {
            ...item,
            ...(patch.weightGrams != null ? scaleScanPortion(item, patch.weightGrams) : {}),
            ...patch,
            // Mexer num valor = o usuário assumiu os números do nome atual.
            ...(VALUE_KEYS.some((k) => k in patch)
              ? { valuesFrom: (patch.name ?? item.name).trim(), reviewed: true }
              : {}),
          };
          return patch.name !== undefined ? syncTableFields(updated) : updated;
        }),
      };
    }),

  chooseAlternative: (id, index) =>
    set((s) => ({
      items: s.items.map((item) => {
        const alt = item.alternatives?.[index];
        if (item.id !== id || !alt) return item;
        // Alternativas valem para o peso da análise; o item pode ter sido ajustado.
        const ratio =
          item.weightGrams != null && item.baseWeightGrams
            ? item.weightGrams / item.baseWeightGrams
            : 1;
        const scale = (n: number | null | undefined) => (n == null ? null : n * ratio);
        const unscale = (n: number | null | undefined) => (n == null ? null : n / ratio);
        const previous: ScanAlternative = {
          name: item.name,
          calories: unscale(item.calories) ?? 0,
          protein: unscale(item.protein) ?? 0,
          carbs: unscale(item.carbs) ?? 0,
          fat: unscale(item.fat) ?? 0,
          fiber: unscale(item.fiber),
        };
        return syncTableFields({
          ...item,
          name: alt.name,
          calories: alt.calories * ratio,
          protein: alt.protein * ratio,
          carbs: alt.carbs * ratio,
          fat: alt.fat * ratio,
          fiber: scale(alt.fiber),
          valuesFrom: alt.name,
          reviewed: true,
          alternatives: item.alternatives?.map((a, i) => (i === index ? previous : a)),
        });
      }),
    })),

  removeItem: (id) =>
    set((s) => ({
      items: s.items.filter((i) => i.id !== id),
      invalidWeightIds: s.invalidWeightIds.filter((value) => value !== id),
    })),

  restoreItem: (item, index) =>
    set((s) => {
      if (s.items.some((i) => i.id === item.id)) return {};
      const items = [...s.items];
      items.splice(Math.min(Math.max(index, 0), items.length), 0, item);
      const weightOk = item.weightGrams == null || isValidScanWeight(item.weightGrams);
      return {
        items,
        invalidWeightIds: weightOk ? s.invalidWeightIds : [...s.invalidWeightIds, item.id],
      };
    }),

  addManualItem: () =>
    set((s) => ({
      items: [
        ...s.items,
        {
          id: `manual-${manualSeq++}`,
          name: '',
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          fiber: null,
          confidence: 1,
        },
      ],
    })),

  confirm: () => {
    // C5 (pente fino 25/11): um segundo toque durante o salvamento repetia os
    // POSTs. Mesma conta e mesma análise reaproveitam o salvamento em curso.
    if (
      confirmInFlight &&
      confirmInFlight.attempt === analysisGeneration &&
      isCurrentOwner(confirmInFlight.owner)
    )
      return confirmInFlight.promise;
    // D01 (debug 18/10): a resposta pode chegar depois de logout/login ou de
    // uma nova análise. Dono e tentativa são capturados antes de salvar.
    const owner = captureSessionOwner();
    const attempt = analysisGeneration;
    const promise = (async () => {
      if (
        get().invalidWeightIds.length > 0 ||
        get().items.some((item) => item.weightGrams != null && !isValidScanWeight(item.weightGrams))
      ) {
        showAlert('Confira o peso', 'Informe um peso entre 0,1 g e 5.000 g em cada item editado.');
        throw new Error('SCAN_CONFIRM_INVALID_WEIGHT');
      }
      const valid = get().items.filter((i) => i.name.trim().length > 0);
      // O servidor recusa valores impossíveis; antes isso virava um "Tente
      // novamente" que nunca funcionava. Diz qual item e o que corrigir.
      const impossible = valid.find((i) => scanItemProblem(i));
      if (impossible) {
        showAlert(
          'Confira os valores',
          `${impossible.name.trim()}: ${scanItemProblem(impossible)}`,
        );
        throw new Error('SCAN_CONFIRM_INVALID_VALUES');
      }
      // M7: sem itens válidos o fluxo caía direto no reset e o modal fechava como
      // se tivesse salvo — o usuário acreditava ter registrado a refeição.
      if (valid.length === 0) {
        showAlert('Nada para adicionar', 'Dê um nome a pelo menos um item antes de confirmar.');
        throw new Error('SCAN_CONFIRM_EMPTY');
      }
      // D2 da spec: allSettled + remoção incremental — item salvo SAI da lista na
      // hora, então um retry após falha parcial reenvia só o que faltou (antes o
      // Promise.all re-salvava os já persistidos, duplicando no diário).
      const results = await Promise.allSettled(
        valid.map((i) =>
          foodLogService
            .addMeal(
              {
                name: i.name.trim(),
                calories: roundScanAmount(i.calories),
                protein: roundScanAmount(i.protein),
                carbs: roundScanAmount(i.carbs),
                fat: roundScanAmount(i.fat),
                fiber: i.fiber == null ? null : roundScanAmount(i.fiber),
                ...(i.weightGrams != null ? { weightGrams: i.weightGrams } : {}),
                // C6: revisão do usuário resolve a dúvida (como no PATCH do diário).
                ...(i.fromScan && !i.reviewed ? { scan: scanDoubt(i) } : {}),
                ...(i.aiEstimate ? { aiEstimate: i.aiEstimate } : {}),
              },
              owner,
            )
            .then((meal) => ({ scanItemId: i.id, meal })),
        ),
      );

      // Outra conta: nada desta resposta pode tocar o diário, o scanner ou alertas.
      if (!isCurrentOwner(owner)) throw new Error('SCAN_CONFIRM_STALE');
      const savedIds = new Set<string>();
      for (const r of results) {
        if (r.status === 'fulfilled') {
          savedIds.add(r.value.scanItemId);
          // D3: reflete no diário/dashboard imediatamente (o cache do dia já
          // carregado não refazia fetch e os itens escaneados "sumiam").
          useFoodLogStore.getState().addMeal(todayString(), r.value.meal);
        }
      }
      // Mesma conta, mas o scanner já é outra tentativa: as refeições são desta
      // conta e ficam no diário; o scan novo não é apagado.
      if (attempt !== analysisGeneration) throw new Error('SCAN_CONFIRM_STALE');
      set((s) => ({ items: s.items.filter((i) => !savedIds.has(i.id)) }));

      const failures = results.filter((r) => r.status === 'rejected').length;
      if (failures > 0) {
        showAlert(
          'Não foi possível adicionar tudo',
          `${failures} ${failures === 1 ? 'item não foi salvo' : 'itens não foram salvos'}. Tente novamente.`,
        );
        throw new Error('SCAN_CONFIRM_PARTIAL');
      }
      set({ ...initialState });
    })().finally(() => {
      if (confirmInFlight?.promise === promise) confirmInFlight = null;
    });
    confirmInFlight = { promise, owner, attempt };
    return promise;
  },

  cancelAnalyze: () => {
    analysisGeneration++;
    analysisController?.abort();
    analysisController = null;
    set({
      isAnalyzing: false,
      analysisErrorAction: null,
      error:
        'Análise interrompida. Confira a solicitação em Créditos para verificar o resultado e a cobrança.',
    });
  },
  reset: () => {
    analysisGeneration++;
    analysisController?.abort();
    analysisController = null;
    set({ ...initialState });
  },
  clear: () => {
    analysisGeneration++;
    analysisController?.abort();
    analysisController = null;
    set({ ...initialState });
  },
}));
