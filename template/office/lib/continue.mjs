// The instruction appended to persona + handoff + notes when a role continues on the other engine.
// v1.7.0 (field report): a continuation never guesses what happened before — it is told the previous session's state.
// previous: 'ended' | 'active' | 'paused' | null (unknown / no office session). An ENDED session is never resumed by
// itself: the new chat summarises and waits for the human.
export const CONTINUE_INSTRUCTION = (from, to, { previous = null } = {}) => {
  const ended = previous === 'ended';
  // v1.7.1: from = null (source engine unknown, e.g. a bare terminal) → a neutral "the previous session"
  const src = from === 'claude' || from === 'codex' ? from : null;
  return [
    `## Handoff: continue from ${src || 'the previous session'} — you are now running on ${to}`,
    `- State: the previous ${src ? `${src} ` : ''}session ${ended ? 'has ENDED (the user closed it)' : previous ? `is ${previous}` : 'state is unknown'}. The user asked for this handoff.`,
    '- The shared context above (.office/context/handoff.md, context/handoff.template.md layout) and the notes are what you know — read them in full.',
    ended
      ? '- Because that session ENDED: do NOT resume its tasks, do NOT dispatch teammates and do NOT start new work on your own. Summarise where things stand (done / not done / next step) in a few lines, then stop and wait for the user to tell you what to do.'
      : '- Continue from "สิ่งที่ยังไม่ได้ทำ" / "Ownership" — do not restart from zero. Check `git status` before editing.',
    '- If the handoff lists an open batch (task_log.py batch): run `python3 scripts/task_log.py batch status`, then `batch adopt --batch <id>` (the owner asked for this handoff), re-check the claimed-but-unrecorded wave (never re-dispatch a child that is still running), and keep looping `batch next` → `batch record` until nothing actionable is left.',
    '- Update .office/context/notes.md at milestones (summaries only, no personal data).',
    '- If another role must help (only for work the user asked for), use the Agent tool / spawn_agent, or `aw spawn --task-id <id> …` (counted against the same budget).',
    '- Never run `aw handoff continue` / `aw handoff --to` yourself — only the user starts another engine.',
  ].join('\n');
};
