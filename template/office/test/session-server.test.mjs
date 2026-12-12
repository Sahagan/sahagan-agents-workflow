// session-server tests — both tests dropped in v1.9.0 console removal:
//
// DROPPED: 'sessions end to end: new session runs session-start; teammates scoped; end asks → wait/cancel → stop →
//   ends with a team snapshot' — depends on POST /api/session, POST /api/chat, POST /api/session/:id/end,
//   POST /api/session/:id/resume, POST /api/chat/:id/stop — all removed with console mode.
//
// DROPPED: 'boot: sessions that were active come back paused (no turn can still be running); ended stays ended' —
//   wrote chats.json and expected sessions to appear in /api/state; buildState() now only uses externalSessions()
//   from events.jsonl (never reads chats.json into session state).
