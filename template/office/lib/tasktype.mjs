// Task type (round 10): which room a teammate's CURRENT task belongs in. Pure: no I/O.
//
//   classifyTask(text, { workMode }) → 'research' | 'dev' | 'design' | 'qa' | null
//     - bridge workMode "review" → qa (the packet says so; no guessing)
//     - otherwise a TH+EN keyword score over the (already redacted) brief. Action verbs weigh 2, nouns 1.
//       No hit, or a tie at the top → null = the teammate stays in its home room.
//   liveHint(tools) → 'research' | null
//     - ≥ 60% of the last 8 tool calls are web tools (WebSearch / WebFetch / codex web_search) → research.
//       Needs at least LIVE_MIN calls so one early WebSearch does not move a cat.
//
// English keywords match whole words (a few listed inflections), so "code" never matches "codex" and
// "ui" never matches "build". Thai has no word breaks: Thai keywords match as substrings.
export const TASK_TYPES = ['research', 'dev', 'design', 'qa'];
export const TASK_ROOM = { research: 'research', dev: 'dev', design: 'design', qa: 'qa' };
export const LIVE_WINDOW = 8;
export const LIVE_MIN = 5;
export const LIVE_RATIO = 0.6;
export const RESEAT_MS = 60 * 1000; // hysteresis: a teammate changes task room at most once per minute
export const WEB_TOOLS = new Set(['WebSearch', 'WebFetch', 'web_search', 'web_search_call', 'web_fetch']);

// [pattern, weight] — English patterns are wrapped in word boundaries below.
const EN = {
  research: [
    ['research(?:es|ing|ed)?', 2], ['investigat(?:e|es|ing|ed|ion)', 2], ['compar(?:e|es|ing|ed|ison)', 2],
    ['survey(?:s|ing|ed)?', 2], ['find out', 2], ['look into', 2], ['summari[sz](?:e|es|ing|ed)', 2], ['summary', 1],
    ['docs', 1], ['documentation', 1], ['sources?', 1], ['benchmark(?:s|ing)?', 1], ['explore', 1],
  ],
  design: [
    ['design(?:s|ing|ed)?', 2], ['redesign(?:s|ing|ed)?', 2], ['mock-?ups?', 2], ['wireframes?', 2],
    ['ui', 1], ['ux', 1], ['layouts?', 1], ['sprites?', 1], ['colou?rs?', 1], ['palette', 1], ['icons?', 1], ['typography', 1], ['fonts?', 1],
  ],
  qa: [
    ['test(?:s|ing|ed)?', 2], ['review(?:s|ing|ed)?', 2], ['qa', 2], ['verif(?:y|ies|ying|ied|ication)', 2],
    ['audit(?:s|ing|ed)?', 2], ['regressions?', 1], ['coverage', 1], ['findings', 1],
  ],
  dev: [
    ['implement(?:s|ing|ed|ation)?', 2], ['fix(?:es|ing|ed)?', 2], ['refactor(?:s|ing|ed)?', 2], ['migrat(?:e|es|ing|ed|ion)', 2],
    ['build(?:s|ing)?', 2], ['debug(?:s|ging|ged)?', 2], ['bugs?', 1], ['code', 1], ['coding', 1], ['endpoints?', 1], ['api', 1], ['schema', 1], ['function', 1],
  ],
};
const TH = {
  research: [['หาข้อมูล', 2], ['ค้นคว้า', 2], ['ค้นหา', 2], ['สรุป', 2], ['เปรียบเทียบ', 2], ['วิจัย', 2], ['เอกสาร', 1]],
  design: [['ออกแบบ', 2], ['ดีไซน์', 2], ['หน้าจอ', 1], ['เลย์เอาต์', 1]],
  qa: [['ตรวจ', 2], ['ทดสอบ', 2], ['รีวิว', 2], ['เทส', 2]],
  dev: [['เขียนโค้ด', 2], ['แก้บั๊ก', 2], ['แก้บัก', 2], ['พัฒนา', 2], ['แก้โค้ด', 2], ['ทำ api', 1]],
};

const compiled = Object.fromEntries(
  TASK_TYPES.map((type) => [
    type,
    [
      ...EN[type].map(([p, w]) => [new RegExp(`(?<![a-z0-9])${p}(?![a-z0-9])`, 'i'), w]),
      ...TH[type],
    ],
  ]),
);

// → { research: n, dev: n, design: n, qa: n } (distinct keywords, weighted)
export const scoreTask = (text) => {
  const s = String(text || '').toLowerCase().slice(0, 4000);
  const out = {};
  for (const type of TASK_TYPES) {
    let n = 0;
    for (const [kw, w] of compiled[type]) if (typeof kw === 'string' ? s.includes(kw) : kw.test(s)) n += w;
    out[type] = n;
  }
  return out;
};

export const classifyTask = (text, { workMode } = {}) => {
  if (workMode === 'review') return 'qa';
  const scores = scoreTask(text);
  const ranked = TASK_TYPES.map((t) => [t, scores[t]]).sort((a, b) => b[1] - a[1]);
  if (!ranked[0][1] || ranked[0][1] === ranked[1][1]) return null; // nothing, or a tie → home room
  return ranked[0][0];
};

// tools: tool names, oldest → newest (only the last LIVE_WINDOW count)
export const liveHint = (tools = []) => {
  const recent = tools.slice(-LIVE_WINDOW);
  if (recent.length < LIVE_MIN) return null;
  const web = recent.filter((t) => WEB_TOOLS.has(t)).length;
  return web / recent.length >= LIVE_RATIO ? 'research' : null;
};

// Hysteresis state machine, shared by the reducer: { type, at, source, base, tools }.
//   base   = the type from the brief (classifyTask), set once per task
//   type   = the effective type the seats use; changes at most once per RESEAT_MS (the first one is free)
export const newTaskState = () => ({ type: null, at: null, source: null, base: null, tools: [] });

export const retype = (st, ts) => {
  const hint = liveHint(st.tools);
  const want = hint || st.base;
  const source = hint ? 'live' : st.base ? 'task' : null;
  if (want === st.type) {
    if (want) st.source = source;
    return st;
  }
  const t = Date.parse(ts);
  if (st.at !== null && Number.isFinite(t) && t - st.at < RESEAT_MS) return st; // too soon: keep the room
  st.type = want;
  st.source = source;
  st.at = Number.isFinite(t) ? t : st.at;
  return st;
};
