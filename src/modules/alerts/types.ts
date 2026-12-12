import type { Alert } from '../../shared/types.js';

export interface AlertsData {
  alerts: Alert[];
  /** Total active alerts, including any not shown. */
  total: number;
  showImages: boolean;
}
