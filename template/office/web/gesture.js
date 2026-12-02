/* Agent Office — map click memory (r19, pure: shared by office.js and test/r19-ui.test.mjs).
 *
 * r18 QA: the first click on a cat starts a follow-zoom, so the camera has moved by the time the second click of a
 * double-click arrives (300–450 ms at human speed) and a fresh hit-test lands on empty floor (→ zoom in) or on another
 * cat. The fix: the FIRST click's hit is remembered as { catId, t } and reused — the second click and the dblclick never
 * hit-test again.
 *
 *   const m = createTapMemory();
 *   m.click(t, hitId, detail)  → the cat this click means (detail ≥ 2 = the 2nd click of a double: the remembered one)
 *   m.dbl(t)                   → the cat the double-click means, or null (null = a double-click on empty floor)
 */
(function (root) {
  'use strict';
  const DBL_MS = 600; // a bit above the usual OS double-click time (macOS default ≈ 500 ms)

  function createTapMemory(windowMs) {
    const win = windowMs || DBL_MS;
    let last = null; // { catId, t } of the first click of a possible double
    const fresh = (t) => !!last && t - last.t >= 0 && t - last.t <= win;
    return {
      click(t, hitId, detail) {
        if ((detail || 1) >= 2 && fresh(t)) return last.catId; // the 2nd click of a double: same cat, no re-hit-test
        last = { catId: hitId || null, t };
        return hitId || null;
      },
      dbl(t) {
        const id = fresh(t) ? last.catId : null;
        last = null;
        return id;
      },
      reset() {
        last = null;
      },
    };
  }

  const api = { DBL_MS, createTapMemory };
  if (root) (root.Office = root.Office || {}).Gesture = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
