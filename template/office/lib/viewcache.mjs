// Small stale-while-revalidate cache for expensive, rarely-changing views.
//   get() → the cached value while `sig()` (cheap: a few stat calls) is unchanged and the value is younger than ttlMs.
//   sig changed (a config / workspace / persona file was edited) → recomputed synchronously: the owner sees the change now.
//   older than ttlMs, same sig → the stale value is returned and ONE refresh runs on the next tick (a request never waits
//   for the slow recompute; folders created / removed without touching a watched file show up within ttlMs).
//   A compute that throws keeps the previous value (a view must never take /api/state down).
export const createViewCache = ({ compute, sig, ttlMs = 60000, now = Date.now, defer = setImmediate }) => {
  let value;
  let has = false;
  let valueSig = '';
  let at = 0;
  let refreshing = false;
  const run = () => {
    try {
      value = compute();
      has = true;
      valueSig = sig(); // after the compute: a sig may depend on what the compute found (e.g. the workspace file's path)
      at = now();
    } catch (err) {
      if (!has) throw err;
      at = now(); // keep serving the old value; try again after the next ttl
    }
  };
  return {
    get() {
      const s = sig();
      if (!has || s !== valueSig) run();
      else if (now() - at > ttlMs && !refreshing) {
        refreshing = true;
        defer(() => {
          try {
            run();
          } finally {
            refreshing = false;
          }
        });
      }
      return value;
    },
    invalidate() {
      has = false;
    },
    stats: () => ({ has, valueSig, age: now() - at }),
  };
};
