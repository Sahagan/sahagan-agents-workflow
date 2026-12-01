// v1.7.0 — is THIS process running inside a Full-access console turn? (the chat id, or null = standard)
// The only trusted signal is process ancestry matched against the server-private state folder (lib/fullaccess.mjs):
// never env, argv, packets or files in .office/. Used by `aw ask` (bridge grant) and by `aw persona` / `aw workspace` /
// `aw handoff continue`, which act exactly like outside the office in a full turn (no proposal cards — the user chose
// "no approvals") and only propose in a standard one. Anything that cannot be checked → null (fail closed).
import { accessRoots } from './folders.mjs';
import { stateDirFor, stateDirUnsafe, fullTurnOfProcess } from './fullaccess.mjs';

export const fullTurnChat = (root, { stateDir = stateDirFor(root), pid = process.pid, info } = {}) => {
  try {
    if (stateDirUnsafe(stateDir, accessRoots(root).write)) return null;
    return fullTurnOfProcess(stateDir, { pid, ...(info ? { info } : {}) });
  } catch {
    return null;
  }
};
