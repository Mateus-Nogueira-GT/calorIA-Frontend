// src/shared/services/diet.service.ts
import api from './api';
import { pushService } from './push.service';
import { todayDayNumber, todayString, tzOffsetMinutes } from '@shared/utils/date';

export type MealType = 'breakfast' | 'lunch' | 'snack' | 'dinner';

export interface MealItem {
  name: string;
  quantity: number;
  unit: string;
  calories: number;
}

export interface PlannedMeal {
  id: string;
  type: MealType;
  title: string;
  suggestedTime: string;
  items: MealItem[];
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** Ausente em backend anterior ao deploy da fibra; undefined = null. */
  fiber?: number | null;
  completedAt: string | null;
  /** Concluída NO dia local consultado — é o campo que a UI deve ler. */
  completedToday: boolean;
}

export interface DietPlan {
  id: string;
  date: string;
  meals: PlannedMeal[];
  totalCalories: number;
  totalProtein: number;
  totalCarbs: number;
  totalFat: number;
  generatedAt: string;
}

/** M8: por que não há plano hoje — só consultado quando getToday devolve null. */
export interface TodayStatus {
  hasActiveDiet: boolean;
  dayMissing: boolean;
  resumableJobId: string | null;
}

export interface DietJobStatus {
  jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  daysCompleted: number;
  totalDays: number;
  dietId: string | null;
  error: string | null;
  /**
   * Só quando status='failed' (backend novo): AI_QUOTA_EXCEEDED | STALE |
   * STEP_TIMEOUT | DIET_STEP_FAILED | … Opcional: backends antigos não mandam.
   */
  errorCode?: string | null;
  /** Mensagem amigável (pt-BR) para o usuário quando status='failed'. */
  errorMessage?: string | null;
}

export const dietService = {
  /**
   * Dia atual da dieta (refeições + metas) — dado principal do dashboard.
   * Envia o dia/data/fuso LOCAIS: sem isso o servidor (UTC) "vira o dia"
   * às 21h BRT e o completedToday não reflete o dia do usuário.
   */
  getToday: () =>
    api
      .get<DietPlan | null>('/diets/today', {
        params: {
          dayNumber: todayDayNumber(),
          date: todayString(),
          tzOffsetMinutes: tzOffsetMinutes(),
        },
      })
      .then((r) => r.data),
  getTodayStatus: () =>
    api
      .get<TodayStatus>('/diets/today/status', { params: { dayNumber: todayDayNumber() } })
      .then((r) => r.data)
      .catch(() => null),
  /**
   * O fuso vai junto com a data: o servidor decide se a refeição já está
   * concluída NAQUELE dia local. Sem tzOffsetMinutes ele compara em UTC e o
   * dia "vira" às 21h BRT (mesmo motivo do getToday acima).
   */
  // `completed` (05/11, cartão do coach): pede o estado em vez de alternar.
  toggleMeal: (mealId: string, opts?: { completed?: boolean; date?: string }) =>
    api
      .patch<{ is_completed: boolean }>(`/diets/meals/${mealId}/toggle`, {
        date: opts?.date ?? todayString(),
        tzOffsetMinutes: tzOffsetMinutes(),
        ...(opts?.completed != null ? { completed: opts.completed } : {}),
      })
      .then((r) => {
        if (r.data?.is_completed) {
          pushService.onRecordSaved().catch(() => {});
        }
        return r.data;
      }),
  /** Geração assíncrona: cada chamada gera 1 dia; chamar em polling até completed. */
  stepJob: (jobId: string) =>
    // Gerar 1 dia via GPT-5 pode passar de 1 min — timeout bem acima do padrão.
    // Body {} explícito: POST com Content-Type json e body vazio é rejeitado pelo Fastify.
    api
      .post<DietJobStatus>(`/diets/jobs/${jobId}/step`, {}, { timeout: 150000 })
      .then((r) => r.data),
  getJob: (jobId: string) => api.get<DietJobStatus>(`/diets/jobs/${jobId}`).then((r) => r.data),
  /** Reabre um job failed — o /step continua do dia em que parou. */
  retryJob: (jobId: string) =>
    api.post<DietJobStatus>(`/diets/jobs/${jobId}/retry`, {}).then((r) => r.data),
  /**
   * Job pending/running mais recente — usado no boot para RETOMAR uma geração
   * interrompida (app fechado no meio). null quando não há job em andamento.
   */
  getActiveJob: () =>
    api
      .get<DietJobStatus>('/diets/jobs/active')
      .then((r) => r.data)
      .catch(() => null),
};
