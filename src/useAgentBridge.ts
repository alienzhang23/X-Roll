import { useEffect, useMemo, useRef } from 'react';
import { request } from './api';
import type { AgentAck, AgentCommand, AgentSync } from './agent';
import type { Project } from './model';

export function useAgentBridge(project: Project | undefined, apply: (command: AgentCommand) => Promise<string | void>, session?: string) {
  const snapshot = useMemo(() => ({ project: project ?? null, revision: crypto.randomUUID() }), [project]);
  const current = useRef({ snapshot, apply });
  current.current = { snapshot, apply };
  useEffect(() => {
    let id: string = session ?? crypto.randomUUID();
    try {
      const key = 'xroll.agent.session.v1';
      id = session ?? sessionStorage.getItem(key) ?? id;
      sessionStorage.setItem(key, id);
    } catch { /* The bridge still works when tab storage is unavailable. */ }
    const controller = new AbortController();
    let timer: number;
    let sent: string | undefined;
    let ack: AgentAck | undefined;

    async function sync() {
      if (controller.signal.aborted) return;
      const incoming = current.current.snapshot;
      const update = incoming.revision !== sent;
      try {
        const response = await request<AgentSync>('/api/agent/sync', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ id, snapshot: update ? incoming : undefined, ack }),
        });
        if (controller.signal.aborted) return;
        sent = response.needProject ? undefined : incoming.revision;
        const command = response.command;
        if (!command) ack = undefined;
        else if (ack?.id !== command.id) {
          try {
            if (command.revision !== current.current.snapshot.revision || command.expiresAt <= Date.now()) {
              throw new Error('项目已更新或指令已过期，请重新读取项目。');
            }
            const exportId = await current.current.apply(command);
            ack = { id: command.id, exportId: exportId || undefined };
          } catch (error) {
            ack = { id: command.id, error: error instanceof Error ? error.message : String(error) };
          }
        }
      } catch {
        // Send the latest snapshot again if the local service restarts.
        sent = undefined;
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(sync, ack ? 150 : 1250);
      }
    }

    void sync();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [session]);
}

