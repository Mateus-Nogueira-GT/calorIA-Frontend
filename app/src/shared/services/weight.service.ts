import api from './api';
import { pushService } from './push.service';

export interface WeightEntry {
  id: string;
  date: string; // YYYY-MM-DD
  weightKg: number;
}

export const weightService = {
  getHistory: () => api.get<WeightEntry[]>('/weight').then((r) => r.data),
  addEntry: (weightKg: number, date: string) =>
    api.post<WeightEntry>('/weight', { weightKg, date }).then((r) => {
      pushService.onRecordSaved().catch(() => {});
      return r.data;
    }),
};
