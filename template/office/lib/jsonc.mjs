// Round 14 — a small JSONC reader (the dialect of VS Code's *.code-workspace files: // and /* */ comments, trailing
// commas, an optional BOM) that also records WHERE every value sits in the text, so lib/workspace.mjs can insert or
// remove one entry of "folders" with a text splice and leave every other byte (comments, key order, formatting) alone.
//
// parseJsonc(text) → plain value (throws JsoncError). parseTree(text) → node:
//   { type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null', start, end, value,
//     members?: [{ key, keyStart, node }], items?: [node] }        (start/end: offsets into text, end exclusive)
export class JsoncError extends Error {
  constructor(message, offset) {
    super(`${message} at offset ${offset}`);
    this.code = 'bad_jsonc';
    this.offset = offset;
  }
}

const MAX_DEPTH = 64;
const NUM_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const STR_RE = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

export const parseTree = (textIn) => {
  const text = String(textIn);
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (msg) => {
    throw new JsoncError(msg, i);
  };
  const ws = () => {
    for (;;) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
      else if (c === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (c === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end < 0) fail('unterminated comment');
        i = end + 2;
      } else return;
    }
  };
  const str = () => {
    STR_RE.lastIndex = i;
    const m = STR_RE.exec(text);
    if (!m) fail('bad string');
    const start = i;
    i += m[0].length;
    return { type: 'string', start, end: i, value: JSON.parse(m[0]) };
  };
  const value = (depth) => {
    if (depth > MAX_DEPTH) fail('nested too deep');
    ws();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      const members = [];
      const out = {};
      ws();
      while (text[i] !== '}') {
        if (text[i] !== '"') fail('expected a key');
        const keyStart = i;
        const key = str().value;
        ws();
        if (text[i] !== ':') fail('expected ":"');
        i++;
        const node = value(depth + 1);
        members.push({ key, keyStart, node });
        Object.defineProperty(out, key, { value: node.value, enumerable: true, writable: true, configurable: true });
        ws();
        if (text[i] === ',') {
          i++;
          ws();
        } else if (text[i] !== '}') fail('expected "," or "}"');
      }
      i++;
      return { type: 'object', start, end: i, value: out, members };
    }
    if (c === '[') {
      i++;
      const items = [];
      ws();
      while (text[i] !== ']') {
        if (i >= text.length) fail('unterminated array');
        items.push(value(depth + 1));
        ws();
        if (text[i] === ',') {
          i++;
          ws();
        } else if (text[i] !== ']') fail('expected "," or "]"');
      }
      i++;
      return { type: 'array', start, end: i, value: items.map((n) => n.value), items };
    }
    if (c === '"') return str();
    for (const [word, v] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return { type: v === null ? 'null' : 'boolean', start, end: i, value: v };
      }
    }
    NUM_RE.lastIndex = i;
    const m = NUM_RE.exec(text);
    if (!m) fail('unexpected character');
    i += m[0].length;
    return { type: 'number', start, end: i, value: Number(m[0]) };
  };
  const root = value(0);
  ws();
  if (i < text.length) fail('trailing characters');
  return root;
};

export const parseJsonc = (text) => parseTree(text).value;
