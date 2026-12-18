import { randomUUID } from 'node:crypto';
import type { AgentAck, AgentAction, AgentCommand, AgentSync } from '../src/agent';
import type { Project } from '../src/model';

type Session = { id: string; project: Project | null; revision: string; updatedAt: number; pending?: AgentCommand };
type Receipt = { id: string; status: 'queued' | 'delivered' | 'failed'; error?: string; exportId?: string; time: number };

export class AgentBridgeError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function agentBridge() {
  const sessions = new Map<string, Session>();
  const receipts = new Map<string, Receipt>();
  const ttl = 90000;
  function fail(id: string, error: string) {
    receipts.set(id, { id, status: 'failed', error, time: Date.now() });
  }
  function prune() {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.pending && (session.pending.expiresAt <= now || now - session.updatedAt > ttl)) {
        fail(session.pending.id, '编辑器没有在任务有效期内处理这条指令。');
        session.pending = undefined;
      }
      if (now - session.updatedAt > ttl) sessions.delete(id);
    }
    for (const [id, receipt] of receipts) {
      if (now - receipt.time > 10 * 60000) receipts.delete(id);
    }
  }
  function list() {
    prune();
    return [...sessions.values()].flatMap(({ id, project, revision }) => project ? [{
      id, project: project.media.name, revision, subtitleCount: project.subtitles.length, cardCount: project.cards.length,
    }] : []);
  }
  function current(id?: string) {
    const visible = list();
    if (id && !visible.some(session => session.id === id)) {
      throw new AgentBridgeError('该编辑会话已离线，或没有打开项目。', 404);
    }
    if (!id && !visible.length) throw new AgentBridgeError('请启动 X-Roll 并在编辑器中打开一个项目。', 404);
    if (!id && visible.length > 1) throw new AgentBridgeError('有多个 X-Roll 项目会话，请指定 session ID。', 409);
    const session = sessions.get(id ?? visible[0].id)!;
    return { session, project: session.project! };
  }
  return {
    list,
    current,
    sync(id: string, snapshot?: { project: Project | null; revision: string }, ack?: AgentAck): AgentSync {
      prune();
      const now = Date.now();
      let session = sessions.get(id);
      if (!session) {
        if (!snapshot) return { needProject: true };
        if (sessions.size >= 32) throw new AgentBridgeError('编辑器会话过多，请关闭闲置标签页。', 429);
        session = { id, ...snapshot, updatedAt: now };
        sessions.set(id, session);
      }
      if (ack && session.pending?.id === ack.id) {
        receipts.set(ack.id, { ...ack, status: ack.error ? 'failed' : 'delivered', time: now });
        session.pending = undefined;
      }
      if (snapshot && snapshot.revision !== session.revision) {
        if (session.pending) fail(session.pending.id, '项目已经更新，请重新读取项目后再提交。');
        Object.assign(session, snapshot, { pending: undefined });
      }
      session.updatedAt = now;
      return { command: session.pending };
    },
    enqueue(id: string | undefined, revision: string, prepare: (project: Project) => AgentAction | undefined) {
      const { session, project } = current(id);
      if (session.revision !== revision) throw new AgentBridgeError('项目已经更新，请重新读取项目后再提交。', 409);
      if (session.pending) throw new AgentBridgeError('此会话已有待处理指令。', 409);
      const action = prepare(project);
      if (!action) return;
      const now = Date.now();
      const command = { ...action, id: randomUUID(), revision, expiresAt: now + 30000 };
      session.pending = command;
      receipts.set(command.id, { id: command.id, status: 'queued', time: now });
      return command.id;
    },
    receipt(id: string) {
      prune();
      const receipt = receipts.get(id);
      if (!receipt) throw new AgentBridgeError('找不到这条指令。', 404);
      const { time, ...data } = receipt;
      return data;
    },
  };
}

