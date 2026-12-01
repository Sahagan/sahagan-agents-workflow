// The instruction appended to persona + handoff + notes when a role continues on the other engine.
// v1.7.0 (field report): a continuation never guesses what happened before — it is told the previous session's state.
// previous: 'ended' | 'active' | 'paused' | null (unknown / no office session). An ENDED session is never resumed by
// itself: the new chat summarises and waits for the human.
export const CONTINUE_INSTRUCTION = (from, to, { previous = null } = {}) => {
  const ended = previous === 'ended';
  return [
    `## Handoff: continue from ${from} — you are now running on ${to}`,
    `- State: the previous ${from} session ${ended ? 'has ENDED (the user closed it)' : previous ? `is ${previous}` : 'state is unknown'}. The user asked for this handoff.`,
    '- The shared context above (.office/context/handoff.md, context/handoff.template.md layout) and the notes are what you know — read them in full.',
    ended
      ? '- Because that session ENDED: do NOT resume its tasks, do NOT dispatch teammates and do NOT start new work on your own. Summarise where things stand (done / not done / next step) in a few lines, then stop and wait for the user to tell you what to do.'
      : '- Continue from "สิ่งที่ยังไม่ได้ทำ" / "Ownership" — do not restart from zero. Check `git status` before editing.',
    '- Update .office/context/notes.md at milestones (summaries only, no personal data).',
    '- If another role must help (only for work the user asked for), use `aw ask --to <role> --task "…"` (goes through scripts/agent_bridge.py and its budget).',
    '- Never run `aw handoff continue` / `aw handoff --to` yourself — only the user starts another engine.',
  ].join('\n');
};
