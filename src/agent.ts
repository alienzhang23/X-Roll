import type { AiResult } from './ai';

export type AgentAction =
  | { kind: 'draft'; result: AiResult }
  | { kind: 'seek'; frame: number }
  | { kind: 'export' };

export type AgentCommand = AgentAction & { id: string; revision: string; expiresAt: number };
export type AgentAck = { id: string; error?: string; exportId?: string };
export type AgentSync = { needProject?: boolean; command?: AgentCommand };

