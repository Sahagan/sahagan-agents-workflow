// The instruction appended to persona + handoff + notes when a role continues on the other engine.
export const CONTINUE_INSTRUCTION = (from, to) =>
  [
    `## Handoff: continue from ${from} — you are now running on ${to}`,
    'Read the handoff (context/handoff.template.md layout) and notes above in full, then continue from "สิ่งที่ยังไม่ได้ทำ" / "Ownership" — do not restart from zero.',
    'Check `git status` before editing. Update .office/context/notes.md at milestones (summaries only, no personal data).',
    'If another role must help, use `aw ask --to <role> --task "…"` (goes through scripts/agent_bridge.py and its budget).',
  ].join('\n');
