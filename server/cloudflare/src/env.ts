import type { PortraitQuota } from './quota';

export interface Env {
  AI: Ai;
  QUOTA: DurableObjectNamespace<PortraitQuota>;
  ALLOWED_ORIGINS: string;
  DAILY_DRAWINGS: number;
  SESSION_DRAWINGS: number;
  NETWORK_DRAWINGS: number;
  NETWORK_SESSIONS: number;
  PAUSED: boolean;
}
