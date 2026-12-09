import api from './api';
import { pushService } from './push.service';
import { bindRequestToOwner, type SessionOwner } from './session-owner';
import { todayString, tzOffsetMinutes } from '@shared/utils/date';

export type AppMealType = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'other';

export interface Meal {
  id: string;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Fibra (g). null/ausente = sem dado. */
  fiber?: number | null;
  /** Peso do registro (g); ausente em respostas antigas. */
  weightGrams?: number | null;
  loggedAt: string;
  mealType: AppMealType;
}

export interface AddMealPayload {
  /** Peso revisado no scanner; persistido em meal_items.quantity_g. */
  weightGrams?: number;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Fibra (g). null/ausente = sem dado. */
  fiber?: number | null;
  /** Data local do registro (YYYY-MM-DD). Default: hoje local. */
  date?: string;
  /** Tipo da refeição — 'other' cai no agrupamento por horário. */
  mealType?: AppMealType;
  /** 05/11: veio do scanner — a dúvida fica guardada para o coach. */
  scan?: { confidence: number; alternatives: string[] };
  /** Estimativa original da IA para o item escaneado (peso e kcal antes de qualquer edição). */
  aiEstimate?: { weightGrams: number; calories: number };
}

export interface DaySummary {
  date: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** S9: fibra do dia (g). Ausente em backend antigo. */
  fiber?: number;
}

export const foodLogService = {
  getMeals: (date: string) =>
    api.get<Meal[]>('/food-log', { params: { date } }).then((r) => r.data),
  /**
   * Totais por dia no intervalo (1 request) — dias sem registro não voltam.
   * S9: inclui as refeições do plano concluídas; o fuso local faz o servidor
   * datá-las como o Dashboard (dia local de completedAt).
   */
  getSummary: (from: string, to: string) =>
    api
      .get<DaySummary[]>('/food-log/summary', {
        params: { from, to, tzOffsetMinutes: tzOffsetMinutes() },
      })
      .then((r) => r.data),
  // Sempre envia a data LOCAL — sem ela o servidor grava CURRENT_DATE (UTC),
  // que às 21h BRT já é "amanhã" e a refeição sumia da lista do dia.
  // C4 (26/11): `idempotencyKey` (Idempotency-Key) faz o servidor devolver a
  // refeição já criada quando o mesmo registro é reenviado (retry após timeout).
  addMeal: async (
    data: AddMealPayload,
    owner?: SessionOwner,
    idempotencyKey?: string,
  ): Promise<Meal> => {
    const binding = owner ? bindRequestToOwner(owner) : undefined;
    const config = idempotencyKey
      ? { ...binding?.config, headers: { 'Idempotency-Key': idempotencyKey } }
      : binding?.config;
    try {
      const response = await api.post<Meal>(
        '/food-log',
        { ...data, date: data.date ?? todayString() },
        config,
      );
      pushService.onRecordSaved().catch(() => {});
      return response.data;
    } finally {
      binding?.release();
    }
  },
  /** Corrige uma refeição (ex.: a IA errou). A data não muda. */
  updateMeal: (id: string, data: Omit<AddMealPayload, 'date'>) =>
    api.patch<Meal>(`/food-log/${id}`, data).then((r) => r.data),
  deleteMeal: (id: string) => api.delete(`/food-log/${id}`).then((r) => r.data),
};
