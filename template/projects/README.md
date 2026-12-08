# Projects

## Task Log
`task-log.jsonl` — append-only JSON Lines format, one update per line

อั่งเปาใช้ `scripts/task_log.py` ตาม [วิธีบันทึกใน WORKFLOW.md](../WORKFLOW.md#task-log) เพื่อบันทึกและอ่านรายการล่าสุดของแต่ละ taskId

## Schema
```json
{
  "taskId": "PROJ-1",
  "agent": "phayu",
  "status": "in_progress",
  "task": "Implement user auth API",
  "files": ["src/auth/index.ts"],
  "startedAt": "2026-06-13T10:00:00Z",
  "completedAt": null,
  "blockers": [],
  "verificationGate": "pending",
  "qaApproved": false
}
```

## Status Values
- `pending` — รอทำ
- `in_progress` — กำลังทำ
- `blocked` — ติดขัด รอ unblock
- `completed` — เสร็จแล้ว
- `failed` — ล้มเหลว
