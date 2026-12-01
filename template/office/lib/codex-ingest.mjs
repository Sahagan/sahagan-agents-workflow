// Notify is a producer only. The Office watcher resolves thread ownership before publishing events.
import path from 'node:path';
import { officePaths, writeJson } from './paths.mjs';
import { summarize } from './redact.mjs';
import { validCodexId } from './events.mjs';

export const codexNotifyDir = (root) => path.join(officePaths(root).cache, 'codex-notify');
export const codexOwnersDir = (root) => path.join(officePaths(root).cache, 'codex-thread-owners');

export const queueCodexStop = (root, payload, { external = false } = {}) => {
  const threadId = payload['thread-id'];
  const turnId = payload['turn-id'];
  if (payload.type !== 'agent-turn-complete' || !validCodexId(threadId) || !validCodexId(turnId)) return;
  const report = typeof payload['last-assistant-message'] === 'string' ? summarize(payload['last-assistant-message'], 400) : '';
  writeJson(path.join(codexNotifyDir(root), `${threadId}.${turnId}.json`), { threadId, turnId, report, external, ts: new Date().toISOString() });
};
