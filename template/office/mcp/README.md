# Desktop MCP Connector — อั่งเปา สำหรับ Claude Desktop & Codex desktop app

ใช้ workflow เดียวกับ Claude Code และ Codex CLI โดยไม่ต้องเปิด terminal

Use the same workflow as Claude Code and Codex CLI without opening a terminal.

---

## Claude Desktop (แนะนำ / Recommended)

### ติดตั้งด้วย .mcpb (ผู้ใช้ทั่วไป / Non-technical users)

1. ผู้ดูแล workspace รัน:
   ```bash
   aw desktop pack
   ```
   → สร้างไฟล์ `agents-workflow.mcpb` ในโฟลเดอร์ปัจจุบัน

2. ส่งไฟล์ `agents-workflow.mcpb` ให้ทีม

3. ผู้ใช้ **ดับเบิลคลิก** ไฟล์ → Claude Desktop จะถามโฟลเดอร์ workspace (เลือกโฟลเดอร์ที่มี `WORKFLOW.md`)

4. เริ่มแชทใหม่ → เลือก prompt **อั่งเปา** จากเมนู connector (ชื่อเมนูขึ้นกับรุ่นของ Claude Desktop)

### ติดตั้งด้วยมือ (Manual install)

เพิ่มใน Claude Desktop settings (JSON):

```json
{
  "mcpServers": {
    "agents-workflow": {
      "command": "node",
      "args": ["/path/to/template/office/mcp/server.mjs", "--workspace", "/path/to/your/workspace"]
    }
  }
}
```

---

## Codex desktop app

### ติดตั้งด้วย aw (แนะนำ / Recommended)

1. รัน:
   ```bash
   aw desktop codex
   ```
   → แสดง TOML block สำหรับ `~/.codex/config.toml`

2. ถ้าต้องการเพิ่มอัตโนมัติ (พร้อม backup):
   ```bash
   aw desktop codex --write
   ```

3. เปิดแอป Codex ใหม่ — แอปอ่าน `~/.codex/config.toml` ชุดเดียวกับ Codex CLI แล้วจะเห็น server `agents-workflow`

### ติดตั้งด้วยมือ (Manual install)

เพิ่มใน `~/.codex/config.toml`:

```toml
[mcp_servers.agents-workflow]
type = "stdio"
command = "node"
args = ["/path/to/template/office/mcp/server.mjs", "--workspace", "/path/to/your/workspace"]
```

> **หมายเหตุ:** Codex Desktop ต้องมี Node.js ≥ 18 ในเครื่อง

---

## Tools ที่ใช้ได้ / Available Tools

| Tool | ทำอะไร | เขียนไฟล์ |
|---|---|---|
| `start_session` | โหลด identity, memory, งานค้าง, handoff | ไม่ |
| `log_task` | บันทึก task-log (validation เดียวกับ Python) | task-log.jsonl |
| `list_tasks` | แสดงงานค้างหรือทั้งหมด | ไม่ |
| `read_workflow` | อ่านไฟล์ที่อนุญาต (WORKFLOW, persona, memories, context) | ไม่ |
| `save_memory` | เขียน/อัปเดต memory + index (ตรวจ PDPA) | memories/ |
| `end_session` | อัปเดต session-state + เขียน handoff | context/ |
| `open_office` | เปิด Virtual Office (detached) แล้วคืน URL | ไม่ |

---

## ความปลอดภัย / Security

- **Path confinement**: ทุก tool จำกัดอยู่ใน workspace root — ห้ามอ่าน `.env`, key, token, `.git`
- **PDPA filter**: `log_task` และ `save_memory` ปฏิเสธข้อความที่มี email, เบอร์โทร, เลขบัตรประชาชน 13 หลัก, หรือเลขบัตรเครดิต
- **ไม่มี network, ไม่มี shell**: server ไม่เรียก internet และไม่รัน shell command
- **Zero npm dependencies**: ใช้เฉพาะ Node.js built-ins (`node:fs`, `node:path`, `node:http`, `node:child_process`)

---

## Virtual Office

เมื่อ connector เขียน event ลง `.office/events.jsonl` Virtual Office จะแสดงแมวอั่งเปา พร้อม badge แหล่งที่มา (`claude-desktop` / `chatgpt-desktop`)

---

## ทดสอบ / Testing

```bash
# MCP protocol + PDPA + path escape + parity tests
node --test template/office/test/mcp.test.mjs

# Python task_log.py (unittest — ไม่ต้องใช้ pytest)
python3 -m unittest discover -s template/tests

# Full office test suite
cd template/office && node --test test/*.test.mjs
```

---

## Workspace ต้องมี / Workspace Requirements

ต้องมีไฟล์ `WORKFLOW.md` อยู่ใน root ของ workspace — server จะปฏิเสธถ้าไม่พบ

The workspace must contain `WORKFLOW.md` at its root — the server exits with an error if it is missing.
