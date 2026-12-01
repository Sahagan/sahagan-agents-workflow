// v1.7.0 — stop a process AND everything it started, on every platform (Stop / End / force end / timeouts).
//
// POSIX: console turns and bridge runs are spawned detached (their own process group), so a signal to -pid reaches the
//   spawn wrapper, the CLI and every tool/shell it started. A pid that is not a group leader gets the signal itself.
// win32: there are no process groups or signals — process.kill() is TerminateProcess on that ONE process, and the CLI
//   (and anything it started) kept running after a Stop (field report, Windows). `taskkill /T /F /PID <pid>` ends the
//   whole tree. Not verified on a real Windows machine yet (the argv is unit-tested with a mocked platform).
// Codex keeps its graceful path on POSIX: callers send ONE SIGINT first (codex writes turn_aborted) and use killTree only
// when it does not exit in time.
import { spawnSync } from 'node:child_process';

const runTaskkill = (args) => {
  const r = spawnSync('taskkill', args, { windowsHide: true, timeout: 10000, encoding: 'utf8' });
  return r.status === 0;
};

// → true when a signal / taskkill was delivered. Never throws.
export const killTree = (pid, { signal = 'SIGTERM', group = true, platform = process.platform, kill = process.kill.bind(process), taskkill = runTaskkill } = {}) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (platform === 'win32') {
    try {
      return Boolean(taskkill(['/T', '/F', '/PID', String(pid)]));
    } catch {
      return false;
    }
  }
  if (group) {
    try {
      kill(-pid, signal);
      return true;
    } catch {
      /* not a group leader / already gone → the process itself */
    }
  }
  try {
    kill(pid, signal);
    return true;
  } catch {
    return false;
  }
};

// SIGTERM now, SIGKILL after graceMs if anything is left (POSIX). win32: one forced tree kill.
export const stopTree = (pid, { graceMs = 5000, platform = process.platform, kill, taskkill, group = true } = {}) => {
  const opts = { platform, group, ...(kill ? { kill } : {}), ...(taskkill ? { taskkill } : {}) };
  const ok = killTree(pid, { ...opts, signal: 'SIGTERM' });
  if (platform !== 'win32' && graceMs >= 0) {
    const t = setTimeout(() => killTree(pid, { ...opts, signal: 'SIGKILL' }), graceMs);
    t.unref?.();
  }
  return ok;
};
