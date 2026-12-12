# 🏢 Virtual Office

ออฟฟิศแมวแบบ local ของ agents-workflow — เห็นทุก agent (Claude Code และ Codex) ว่าใครทำอะไรอยู่แบบ live
และอ่านได้ว่าแต่ละตัวทำอะไร **สั่งงานใน VS Code / terminal แล้วมาดูที่ office** (command in VS Code / a terminal, watch in the office)

## โหมดดูอย่างเดียว (viewer) — ค่าเริ่มต้น / Viewer mode — the default (r19)

office **ดูอย่างเดียว**: ไม่เริ่ม ไม่หยุด ไม่สั่ง ไม่จบ ไม่ส่งต่อ ไม่อนุมัติ และไม่เปลี่ยนสิทธิ์ของ session ใดๆ คุณคุยกับอั่งเปาใน Claude Code (VS Code extension หรือ terminal) หรือ Codex ตามปกติ แมวของแต่ละ session จะเดินเข้ามาเอง
*EN:* the office never starts, stops, steers, ends, hands off, approves or changes access. You talk to อั่งเปา in Claude Code (the VS Code extension or a terminal) or Codex, and each session's cats walk in by themselves.

- **ตั้งค่า:** `office/config.json` — เพิ่มตัวเลือกได้ตามหัวข้อด้านล่าง (`extraFolders`, `media`, `sound`, …) `aw upgrade` ไม่เขียนทับ
- **ฝั่ง server:** ทุก endpoint ที่ควบคุม session ตอบ `403 {"code":"viewer_mode"}` เช่น chat start/send/queue/interrupt/stop, session new/wake/end/force-end/rename, handoff/continue, การอนุมัติ proposal, การสลับสิทธิ์/Full access, อนุมัติโฟลเดอร์, persona และ uploads ส่วน endpoint สำหรับอ่านยังเปิดอยู่ เช่น `/api/state`, `/api/events`, media sign/serve และ `/api/transcript`
- **ฝั่ง UI:** ซ่อนช่องพิมพ์, "คุยกับอั่งเปา", New session/wake/end/rename, "ส่งต่อให้ Codex", ตัวเลือกสิทธิ์, การ์ดอนุมัติ, การสร้าง persona และ ⋯ ในรายการ session ส่วนแผนที่ กล้อง แมว ไฟ usage feed และ drawer ยังอยู่
- **CLI:** ใน viewer `aw ask` / `aw persona` / `aw workspace` / `aw handoff` ที่รันจาก session ใน VS Code หรือ terminal ทำงานเหมือนรันนอก office (ไม่มีการ์ด เพราะไม่มีใครกดอนุมัติได้) · `aw handoff` เขียนไฟล์อย่างเดียว · `aw handoff continue` รันเลย · bridge worker ยังต้องขออนุมัติเหมือนเดิม
- **คลิกแมว = drawer ของ session นั้นเอง** (อ่านอย่างเดียว) แสดง badge ที่มา ชื่อ session เวลาเริ่ม ทีมที่เรียกมา feed และ **บันทึกการทำงาน (transcript reader)** ได้แก่ prompt ของผู้ใช้ ข้อความตอบ (markdown) tool call พร้อม args สั้นๆ และ ✓/✕ การเรียก subagent และรูป
  - Claude: อ่านจาก `transcript_path` ที่ hook ได้มา (`~/.claude/projects/…/<session>.jsonl` หรือ `<session>/subagents/agent-<id>.jsonl` สำหรับ subagent) · Codex: อ่านจาก rollout ของ thread นั้น
  - path มาจาก thread index ฝั่ง server เท่านั้น (`.office/cache/threads/`) และตรวจทุกครั้งที่อ่าน: ต้องอยู่ใต้โฟลเดอร์ของ CLI นั้นจริง เป็นไฟล์ปกติที่ไม่ใช่ symlink และชื่อไฟล์กับ id ในไฟล์ต้องตรงกับ thread
  - อ่านทีละช่วง byte ที่จำกัดขนาด เลื่อนขึ้นเพื่อโหลดก่อนหน้า บรรทัดใหม่มาทาง `/api/events` เส้นเดิม (ไม่มี EventSource เพิ่ม) · ไฟล์ถูกตัดสั้นหรือถูกแทนที่ → โหลดใหม่
  - ผ่าน PDPA redactor ทุกข้อความ ตัด system prompt, reminder, thinking, output ดิบของ tool และ absolute path ออก · **ไม่เขียนลง `events.jsonl`** และไม่อยู่ใน `/api/state` · ต้องมี token
- **Task map (`GET /api/tasks`, ต้องมี token, อ่านอย่างเดียวทุกโหมด):** สร้างจาก `projects/task-log.jsonl` (v1 + v2) รวม run ใน ledger ที่ยังไม่มี event → `{ ok, sig, generatedAt, malformed, tasks[], edges[] }` · task = `{ id, title, status, tracked, createdAt, createdBy (owner|angpao|unknown), completedAt, completedBy{role,engine}, parent, dependsOn, related, lastAction, blockers, qaApproved, verificationGate, updatedAt, agents[{role,engine,firstAt,lastAt,events}], timeline[{at,event,actor{role,engine,model?},summary,status?,from?,to?,result?,category?,source: log|ledger}] }` · edge = `{ from, to, kind: parent|depends|related }` · คำนวณใหม่เมื่อ size/mtime ของ log หรือ ledger เปลี่ยนเท่านั้น · `?since=<sig>` ตอบ `{ ok, unchanged: true, sig }` เมื่อไม่มีอะไรเปลี่ยน · `/api/events` ส่ง `event: tasks` `{ sig, at }` (ไม่มีข้อมูลงาน) เมื่อไฟล์เปลี่ยน ให้ UI ดึงใหม่ · ไม่มี absolute path ใน payload
  - event อัตโนมัติ (`assign` / `agent_result` / `handover`) มาจาก `aw spawn --task-id`, bridge (`agent_bridge.py`) และ Claude hook เมื่อ Agent `description` ขึ้นต้นด้วย `[TASK-ID]` · ไม่มี `status` จึงไม่เปลี่ยนสถานะงาน · เขียนเฉพาะ taskId ที่อั่งเปาสร้างไว้แล้ว · best-effort ไม่ทำให้การ spawn/hook ล้ม · กฎการบันทึกอยู่ที่ WORKFLOW.md หัวข้อ Task-log
  - *EN:* `GET /api/tasks` (token, read-only) derives the task map from the task log + unlogged ledger runs; the SSE `tasks` ping carries no task data.
- **แท็บ "แผนที่งาน" / Task map (CORE-21c, `web/taskmap*.js`):** ดูอย่างเดียว อ่าน `GET /api/tasks` แล้วรีเฟรชเมื่อ SSE `tasks` ping มา · มุมมอง **แผนที่** (mind-map ต่อ lane) / **รายการ** (outline สำหรับ screen reader และมือถือ) / **ไทม์ไลน์** (Gantt, ซูม สัปดาห์ · เดือน · ไตรมาส · ปี) · **เต็มพื้นที่** ครอบฝั่งซ้ายทั้งหมด รายละเอียดอยู่ขวา แผงขวายังใช้ได้ · งานยาว: ทุก task บอกช่วงเวลาและระยะเวลา ("3 เดือน 12 วัน") งานเปิดที่ไม่มี event เกิน 14 วันมีตรา "นิ่ง" และงานเปิดไม่ถูกพับเองไม่ว่าจะเก่าแค่ไหน (งานที่เสร็จเกิน 7 วันพับเป็นแถบเดียวต่อ lane) · หลายงานที่ไม่เกี่ยวกัน: จัดเป็น lane ตาม prefix ของ task id (`CORE-`, `PILOT-APP-`, … ไม่มี prefix = อื่น ๆ) · ตัวกรองวันที่เป็นปฏิทิน (เลือกช่วง, เปลี่ยนเดือน/ปีเร็ว, preset, ใช้คีย์บอร์ดได้, พ.ศ. ใน TH) ใช้กับ span `[createdAt, completedAt หรือ now]` · ลองโดยไม่ต้องมี backend: `index.html?mock=1&tab=taskmap` (`&tmN=600` ทดสอบขนาด, `&tmNow=2026-12-12T12:00` ล็อกเวลา)
  - *EN:* the Task map tab is viewer-only (GET `/api/tasks` + the `tasks` ping): Map / List / Timeline views, a Full view over the whole left side, lanes by task-id prefix, stale markers, long-running durations and a calendar date-range filter. Try it with `index.html?mock=1&tab=taskmap`.
- **badge ที่มา:** `Office` / `VS Code` / `CLI` / `Codex` บนแมว (ป้ายชื่อ session) ใน chip และในรายการ session
  - Claude Code 2.1.333: ค่า `CLAUDE_CODE_ENTRYPOINT` คือ `claude-vscode` (extension) และ `sdk-cli` (`claude -p`) แต่ **ค่านี้สืบทอดไปยัง process ลูก** — `claude -p` ที่เปิดจาก Bash ของ session ใน VS Code ก็ได้ `claude-vscode` ด้วย (ตรวจแล้ว)
  - office จึงดู process: ถ้า `claude` ตัวที่ใกล้ hook ที่สุดเป็น binary ใน `~/.vscode*/extensions/` (หรือ `.cursor` / `.windsurf`) = VS Code ไม่ใช่ = CLI · ใช้ entrypoint เฉพาะเมื่อไม่มีข้อมูล process (Windows)
  - Codex: `originator: codex_vscode` / `source: vscode` = VS Code, exec/cli = CLI
- **ชื่อบนแมว:** "อั่งเปา · <ชื่อ session>" ยาวประมาณ 28 ตัวอักษร ชื่อเต็มอยู่ใน tooltip
  - ชื่อบอกว่า session **กำลังทำอะไรอยู่ตอนนี้** (v1.8.1, `lib/title.mjs`) เรียงตามนี้: ชื่อที่ตั้งไว้ชัดเจน (record `summary` / `custom-title` ใน transcript หรือชื่อ thread ของ Codex ที่ตั้งด้วย `/rename` อ่านจาก `$CODEX_HOME/session_index.jsonl`) → prompt ล่าสุดที่มีความหมาย (Codex ใช้ `UserMessage` ล่าสุด) → prompt แรกที่มีความหมาย → `ai-title` ของ Claude Code (เขียนครั้งเดียวจาก prompt แรก)
  - ไม่ใช้ slash command / skill (`/session-start`, `$skill`), เนื้อหา skill หรือ system reminder เป็นชื่อ รวมถึง prompt ที่**ขึ้นต้น**ด้วยแท็กภายใน (`<task-notification>` ที่ Claude Code ส่งมาตอน subagent เบื้องหลังเสร็จ, `<system-reminder>` …) แม้แท็กปิดจะหายไป hook คิดชื่อจาก prompt เต็ม (summary ของ event ถูกตัดที่ 140 ตัวอักษร) และ path เต็มในชื่อจะเหลือแค่ `…/<ชื่อไฟล์>`
  - `/tmp …`, `/Users/…` และ `$HOME …` เป็น prompt ปกติ ไม่ใช่ command · prompt สั้นมาก (ไม่ถึง 8 ตัวอักษร) หรือแค่ตอบรับ ("ok", "ลุยต่อ", "เป็นไงบ้าง") คงชื่อเดิมไว้ ชื่อจึงไม่กระพริบ ยกเว้น prompt สั้นที่ยังมีตัวอักษร 5 ตัวขึ้นไปใน 2 คำ หรือเป็นภาษาไทย เช่น "แก้ bug"
  - office session ใช้ชื่อ session ของตัวเอง (ชื่อที่ผู้ใช้ตั้ง หรือข้อความจริงข้อแรก)
  - ผ่าน redactor ทุกครั้ง · อั่งเปาไม่มีเลข #2/#7 แล้ว (เลขเดิมนับแมวค้างด้วย)
- **เดินออกเมื่อไม่มีความเคลื่อนไหว:** session จาก VS Code/CLI/Codex ที่ไม่มี event นาน `externalIdleMinutes` นาที (ค่าเริ่มต้น 20) จะเดินออกจาก office โดยไม่ถูกจบหรือ kill (office ไม่ควบคุมมัน) และเดินกลับเมื่อมี event ถัดไป
  - SessionEnd ของ VS Code หรือ terminal แบบ interactive → ออกทันที · `claude -p` ยิง SessionEnd ทุกครั้งที่รันจบ จึงนับเป็นจบ turn แล้วใช้กฎ idle แทน
  - ใช้เวลาของ event จึง restart แล้วไม่ปลุกแมวเก่า · session id ของ Claude หนึ่งตัว = แมวอั่งเปาหนึ่งตัว (resume office session จาก VS Code ก็ยังเป็นแมวตัวเดิม)
- **ห้องหัวหน้ามีหลายโต๊ะ:** `bossSeats` (ค่าเริ่มต้น 4, 1–6) ให้ session อั่งเปาที่เห็นอยู่คนละโต๊ะ
  - โต๊ะไม่สลับไปมาตาม event · โต๊ะหลักเป็นของคนที่นั่งอยู่จนกว่าจะออก แล้วจึงให้ session ที่เคลื่อนไหวล่าสุด · เกินจำนวนโต๊ะไปห้องนั่งเล่น
  - ตำแหน่งโต๊ะอยู่ใน `web/world.js` `SEATS.head`
- **subagent ที่ไม่ใช่ Agent tool ไม่กลายเป็นอั่งเปา:** `agent_type` ว่าง (helper ภายในของ Claude Code) ไม่มีแมว · type ที่ไม่รู้จักเป็นแมวผู้ช่วยทั่วไป · background task ไม่ใช่ agent
- **usage gauge:** viewer ไม่มี stream ของตัวเอง
  - Claude: ใช้ statusline ของ session ใน terminal (`hooks/claude-statusline.mjs`) หรือข้อความ rate_limit ใน transcript · ไม่มีรายงานภายใน 6 ชม. → ซ่อน gauge พร้อม tooltip บอกเหตุผล (VS Code extension ไม่เรียก statusline)
  - Codex: ใช้ `token_count` ใน rollout เหมือนเดิม

### เรียกเพื่อนร่วมทีมจาก VS Code / terminal / Spawning teammates from VS Code or a terminal

- **Agent tool (subagent ใน `.claude/agents/*.md`)** แสดงในออฟฟิศอัตโนมัติ: `dev-lead` → พายุ, `qa-lead` → ใต้ฝุ่น, `uxui-designer` → ติ่มซำ, `researcher` → โบนัส (จับคู่ด้วยชื่อใน frontmatter/ชื่อที่แสดง)
- **persona CLI (`claude -p` / `codex exec`)** ให้ครอบด้วย wrapper ทุกครั้ง แม้ cwd อยู่ใน repo อื่น:

```bash
node <workflow>/office/bin/spawn.mjs --workspace <workflow> --role phayu --engine claude --task "สรุปงาน" \
  --cwd <project repo> -- claude -p "$(cat <workflow>/persona/dev-lead.md) …"
aw spawn --role bonus --engine codex --task "research" -- codex exec --json "…"   # เหมือนกัน (aw spawn = spawn.mjs)
```

  - parent = session ที่เรียก: หาเองจาก `CLAUDE_CODE_SESSION_ID` (Claude Code 2.1.333 ส่งให้ Bash ตรวจแล้วว่าเท่ากับ `session_id` ของ hook) หรือ `CODEX_THREAD_ID` · หรือระบุ `--parent-session <id>`
  - cwd นอก workflow root: event ยังมาที่ workspace นี้ (`OFFICE_WORKSPACE`) และ `claude` ลูกได้ hooks ของ office ผ่าน `--settings` (repo นั้นไม่มี hooks ของ office) · ปิดได้ด้วย `--no-office-hooks`
  - `codex exec --json` ลงทะเบียน thread ของตัวเองพร้อม parent จาก stdout แม้ไม่ใส่ `--tee` · wrapper คุมการเกิด/จบของ process ส่วน rollout ให้ transcript
  - stdin ปิดเสมอ (ยกเว้น `--stdin`) จึงใช้กับ `run_in_background` ได้ · ใน viewer ไม่ต้องขออนุมัติ
  - (1.10.0) model และ effort มาจากตารางโมเดล (`interconnect/model-budget-policy.json` `taskModels`): `--category <หมวด>` หรือหมวดตั้งต้นของ `--role` · คำสั่ง `claude`/`codex` ที่ยังไม่มี model/effort ได้ `--model X --effort Y` / `-m X -c model_reasoning_effort="Y"` เติมให้ · อ่าน flag ทุกรูปแบบ (`-mX`, `-cmodel=X`, `--config=model=X`, `--model=X` …) คำสั่งที่ตั้งโมเดลอื่น, `--fallback-model` หรือ Codex profile ถูกปฏิเสธ (exit 6) เว้นแต่ `--model-override "<เหตุผล>"` ตั้งซ้ำสองครั้งถูกปฏิเสธเสมอ · policy อ่านไม่ได้หรือไม่มีตาราง = ปฏิเสธ (fail closed) · `env claude …` / `npx codex …` / `.cmd` ถูกตรวจเหมือนเรียกตรง · ลบ `CLAUDE_CODE_SUBAGENT_MODEL` ออกจาก env ของลูก · หมวด premium ต้องมี `--premium-reason` และนับเพดาน premium ของ `--task-id` · launcher script ที่ไม่ใช่ `claude`/`codex` ได้ `OFFICE_MODEL` / `OFFICE_EFFORT` (และ `ANTHROPIC_MODEL` / `CLAUDE_CODE_EFFORT_LEVEL` สำหรับ engine claude) พร้อมคำเตือนว่าตรวจไม่ได้ · ledger, `.office/agents.json` และ event บันทึก category / model / effort
  - แมวลูกเดินเข้าห้องตามประเภทงาน อยู่ในทีมของ session ที่เรียก และอ่าน transcript ได้ใน drawer

- **ไม่บังคับ** — ติดตั้งเมื่อเลือกเท่านั้น (`aw init --office` หรือ `aw office --install`) ไม่ติดตั้งก็ใช้ workflow ได้ครบ
- Node 18+, **zero npm dependencies**, ตัว office ไม่มี CDN / telemetry / network call ภายนอก (ตัว CLI ของ agent คุยกับ Anthropic/OpenAI ตามปกติ และโบนัสใช้ WebSearch/WebFetch ได้ — ดูด้านล่าง)
- server ฟังเฉพาะ `127.0.0.1` · ตรวจ `Host` (กัน DNS rebinding) · POST และ endpoint ส่วนตัวต้องมี token จากลิงก์ที่พิมพ์ตอนเปิด · ตรวจ `Origin`
- **token (r19):** `GET /` **ไม่ฝัง token** ลงในหน้า แผนที่และสถานะยังเปิดดูได้บน loopback แต่การอ่าน transcript และ media ต้องเปิดจากลิงก์ที่ `aw office` พิมพ์ (`?token=…`, แท็บเก็บใน sessionStorage) · **ถ้าสงสัยว่า token รั่ว ให้ `aw office --rotate-token`** (token ใหม่จะถูกบันทึกหลัง server listen สำเร็จเท่านั้น ถ้า port ถูกใช้อยู่ token เดิมไม่เปลี่ยนและมีข้อความบอก)
- **token คงเดิมข้าม restart (1.7.1)** — หนึ่ง token ต่อ workspace เก็บที่ `~/.agents-workflow/office-state/<id>/token.json` (ไฟล์ 0600, โฟลเดอร์ 0700 — โฟลเดอร์ state ของ server ที่ agent แบบ Standard อ่าน/เขียนไม่ได้) แท็บที่เปิดค้างไว้จึงใช้ต่อได้หลังรัน `aw office` ใหม่ · `aw office --rotate-token` สร้าง token ใหม่ (แท็บเก่าจะเห็นแถบ "office ถูกรีสตาร์ท/เปลี่ยน token — เปิดลิงก์ใหม่จาก terminal หรือรัน aw office" และข้อความที่พิมพ์ไว้ยังอยู่ · reload หน้าก็ได้ token ใหม่) · ถ้าโฟลเดอร์ state อยู่ในโฟลเดอร์ที่ agent เขียนได้ หรือเขียนไม่ได้ → ใช้ token ใหม่ทุกรอบเหมือนเดิม (fail closed) · *EN:* the token now survives a restart (one per workspace, kept 0600 in the server-private state folder); `aw office --rotate-token` makes a new one and old tabs get a clear restart/token-changed banner with the draft kept.
- **"API" ใน office = ท่อ HTTP ภายในเครื่องสำหรับหน้า UI เท่านั้น ไม่ใช่ paid model API** — agent ทุกตัวรันผ่าน CLI ที่ login ด้วย subscription (`claude` = claude.ai, `codex` = ChatGPT) และตัด `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `OPENAI_API_KEY`, `CODEX_API_KEY` ออกจาก environment ทุกครั้ง · **ก่อนรันจริงทุกครั้งตรวจว่า CLI login แบบ subscription** (`claude auth status` / `codex login status`, cache ผลที่ผ่าน 10 นาทีใน `.office/cache/login.json`) — `aw handoff continue`, ปุ่มสั่งงาน/`POST /api/request` และ `aw ask` ถ้า login ด้วย API key หรือไม่ได้ login จะปฏิเสธ (`not_logged_in`) และไม่เริ่ม worker · server ตรวจแบบ async และ warm cache ตอนเริ่ม จึงไม่ค้าง

## ใช้งาน

```bash
aw office                       # เปิด http://127.0.0.1:4777/?token=… ในเบราว์เซอร์
aw office --port 0 --no-open    # ให้ระบบเลือก port, ไม่เปิดเบราว์เซอร์
aw office --rotate-token        # สร้าง token ใหม่ (แท็บเก่าต้องเปิดลิงก์ใหม่)
aw ask --to taifoon --task "review src/auth.ts"           # มอบหมายผ่าน bridge (รอผล)
aw ask --to phayu@codex --task "…" --own src/x.ts --no-wait
aw ask --check <taskId> · aw ask --list
aw persona add --id kanom --name "ขนม" --role "Data Analyst" --dry-run   # persona ใหม่ (ดู "Persona ใหม่และการขออนุมัติ")
aw persona list · aw persona show kanom · aw persona remove kanom
aw spawn --role phayu --engine claude --task "…" -- claude -p "…"   # (r19) persona CLI ที่ office มองเห็น (ดูด้านบน)
aw handoff                      # เขียน .office/context/handoff.md ใหม่ — แค่นั้น ไม่เปิดอะไรต่อ
aw handoff continue --to codex --role phayu                 # (คุณสั่งเอง) ส่งต่อให้ Codex ทำต่อ — ใน office session มาตรฐานจะเป็นการ์ดให้อนุมัติ
aw doctor                       # ตรวจ Node, Python, login แบบ subscription, hooks
aw office --font ~/fonts/MyFont.ttf   # ใช้ฟอนต์ของคุณเอง (ดู "ภาษาและฟอนต์")
aw office --font none                 # เลิกใช้ กลับไปฟอนต์ของระบบ
```

## ภาษาและฟอนต์ / Language and font

**ภาษา (TH/EN)** — UI และข้อความของ `aw office` ใช้ภาษาที่เลือกตอน `aw init` / `aw upgrade` (เก็บใน `office/config.json` → `"lang": "th" | "en"`; workspace รุ่นเก่าที่ยังไม่มีค่านี้ ดูจากบรรทัด *Response Language: English* ต้น `WORKFLOW.md` — มี = `en`, ไม่มี = `th`) · ปุ่ม TH/EN บนหัวหน้าเปลี่ยนได้ทันที และจำค่าของเบราว์เซอร์นั้นไว้ · `/api/state` ส่ง `ui.lang`

**ฟอนต์ของคุณเอง** — package นี้ **ไม่มีไฟล์ฟอนต์ใดๆ** ถ้าต้องการใช้ฟอนต์ที่คุณมีสิทธิ์ใช้:

```bash
aw office --font /path/to/MyFont.ttf     # .ttf | .otf | .woff | .woff2, ไม่เกิน 20 MB
```

- ตรวจนามสกุล ขนาด และ header ของไฟล์ (magic bytes) ก่อน แล้วคัดลอกไปที่ `.office/fonts/custom.<ext>` และบันทึก `"font": {"file", "family"}` ใน `office/config.json` (`aw upgrade` ไม่เขียนทับ) — ชื่อ family อ่านจาก name table ของ .ttf/.otf ถ้าอ่านไม่ได้ใช้ `OfficeCustom`
- server ส่งไฟล์ที่ `GET /fonts/custom.<ext>` เท่านั้น (127.0.0.1, `Content-Type` ตามชนิด, `Cache-Control: private, no-cache` + ETag) — ไม่มี directory listing, path อื่นใต้ `/fonts/` ได้ 404, ไม่ตาม symlink · `/api/state` ส่ง `ui.font = {family: "OfficeCustom", name, url, format}` หรือ `null`
- UI โหลดด้วย `@font-face` (`font-display: swap`) ใช้ทั้งหน้า และ fallback เป็นฟอนต์ของระบบระหว่างโหลด
- ⚖️ **ฟอนต์เชิงพาณิชย์ส่วนใหญ่ห้ามแจกจ่ายต่อ** — `.office/` อยู่ใน `.gitignore` จึงอยู่ในเครื่องคุณเท่านั้น อย่า commit, แชร์ หรือ publish ไฟล์นี้ · repo และ npm package นี้ไม่รวมไฟล์ `.ttf/.otf/.woff/.woff2` เลย (มี test ตรวจ)

*EN:* The UI and `aw office` messages follow the workspace language (`office/config.json` `"lang"`, or the WORKFLOW.md English directive for older workspaces); the header toggle overrides it per browser. Bring your own font with `aw office --font <file.ttf|otf|woff|woff2>` (≤ 20 MB, header-checked): it is copied to `.office/fonts/custom.<ext>` (gitignored, local only), recorded in `office/config.json`, served only at `/fonts/custom.<ext>` and exposed as `ui.font` in `/api/state`; `aw office --font none` removes it. **Commercial fonts usually forbid redistribution — never commit or share the file.** This package ships no font files.

## รูปภาพ / Images

**แนบรูปให้ agent ผ่าน bridge** — ส่งรูปด้วย `aw ask --attach <รูป>` หรือ `POST /api/request` `attachments: [uploadId]` · png, jpg/jpeg, webp, gif · ไม่เกิน 10 MB ต่อรูป, 4 รูปต่อข้อความ (ตั้งได้ใน `office/config.json` → `media`) · **รูปอาจมีข้อมูลส่วนบุคคล — เก็บในเครื่องนี้เท่านั้น**

- `POST /api/uploads` ตรวจ magic bytes (ไม่เชื่อนามสกุลหรือ Content-Type) แล้วเก็บเป็น `.office/uploads/<id สุ่ม>.<ext>` (ไฟล์ 0600, โฟลเดอร์ 0700, อยู่ใน `.gitignore`) — **ไม่เก็บชื่อไฟล์เดิม** · ลบได้ด้วย `DELETE /api/uploads/:id`
- แต่ละ engine ได้รูปแบบนี้ (ตรวจด้วยการรันจริงกับ CLI ที่ติดตั้ง 2026-12-01):
  - **Codex** — `codex exec --image <ไฟล์>` (และ `exec resume --image <ไฟล์>` สำหรับเทิร์นต่อ) · ตามด้วย `--json` เสมอ เพราะ `--image` รับหลายค่า จะได้ไม่กิน session id หรือ `-`
  - **Claude** — `claude -p --input-format stream-json`: stdin เป็น user message เดียวที่มี text + `image` block (base64) · รูปที่ใหญ่กว่า 3.75 MB (เพดาน 5 MB ต่อรูปของ API หลัง base64) ส่งเป็น path ใน prompt แทน + `--add-dir <โฟลเดอร์ uploads>` ให้ Read tool เปิดได้ (ทุก role มี Read)
  - **Claude แบบ Full access** — input เป็น text ธรรมดา (ไม่มี image block) → ทุกไฟล์แนบรวมรูปส่งเป็น path ใน prompt + `--add-dir <โฟลเดอร์ uploads>` แล้ว model เปิดด้วย Read (ดู "รูปใน Full access" ด้านล่าง)
  - **Bridge** (`aw ask --attach <รูป>` หรือ `POST /api/request` `attachments: [uploadId]`) — คัดลอกรูปไปที่ `context/agent-bridge-packets/attachments/<taskId>-…/` (0600, gitignored) และใส่ใน packet `attachments: [{path, mime, bytes}]` · bridge ส่ง `--image` ให้ Codex และ `--add-dir` + ชื่อไฟล์ใน prompt ให้ Claude (เปิดด้วย Read)
- รูปไม่ถูกส่งไปที่อื่นนอกจาก CLI ลูกในเครื่อง (ซึ่งส่งให้ผู้ให้บริการโมเดลของมันตามปกติ)

**รูปที่ agent สร้าง** — office ตรวจจาก (1) Claude `Write`/`Edit`/`MultiEdit`/`NotebookEdit` ที่ path ลงท้ายด้วยนามสกุลรูป, (2) Codex `file_change` หรือ item ที่มี path ของไฟล์รูป, (3) path รูปที่ถูกพูดถึงในคำตอบสุดท้าย, (4) path รูปในคำตอบของ bridge worker — นับเฉพาะไฟล์ที่มีอยู่จริง เป็นรูปจริง (magic bytes) และอยู่ใน workspace root หรือโฟลเดอร์ใน `.code-workspace` (realpath, symlink ที่ชี้ออกนอกถูกปฏิเสธ)

- chat stream ได้ `event: media` `{path, url, kind: "attached"|"produced", bytes, uploadId?}` · `path` เป็น path แบบ `/` สัมพัทธ์กับโฟลเดอร์ workspace (โฟลเดอร์ที่มี `.code-workspace`)
- `GET /media/file?path=…` และ `GET /media/upload/:id` เสิร์ฟเฉพาะรูป (png/jpeg/webp/gif — ไม่มี svg) ใน workspace เท่านั้น, ไม่เกิน 25 MB, `nosniff` + CSP `default-src 'none'` · ใช้ได้ด้วย **signed URL** (`exp` + `sig` = HMAC-SHA256 ของ path+expiry ด้วย key ที่ derive จาก token ของ workspace, อายุ 30 นาที · 1.7.1: restart แล้วลิงก์ที่ยังไม่หมดอายุใช้ต่อได้, `--rotate-token` แล้วใช้ไม่ได้) ให้ `<img src>` ทำงานได้โดยไม่ต้องมี header หรือด้วย header `X-Office-Token` · ลิงก์หมดอายุขอใหม่ได้ที่ `POST /api/media/sign`
- `chats.json` เก็บแค่ index ของ path (`media: [{path, kind, at}]`, ≤ 50 ต่อแชต, ไม่มี byte ของรูป) · `events.jsonl` ได้ event `media` ที่มีแค่นามสกุล/ขนาด **ไม่มีชื่อไฟล์**

**รูปที่ Codex วาด (1.7.0)** — เครื่องมือสร้างรูปในตัวของ Codex บันทึกไฟล์ไว้ที่ `$CODEX_HOME/generated_images/<thread id>/` (นอก workspace) และ `codex exec --json` **ไม่มี event ของการสร้างรูปเลย** (ตรวจจริงกับ codex-cli 0.172.0: มีแค่ `thread.started` · rollout มี `item_completed` → `item.type: "Extension"`, `kind: "image_gen.generation"`, `savedPath`) office จึงรู้ thread ของรอบนั้นเอง (แชต Codex: `thread.started` · bridge worker: บรรทัด `session id:` แรกใน header ของ stderr artifact) แล้วดูเฉพาะโฟลเดอร์ของ thread นั้น เฉพาะไฟล์ที่เกิดหลังรอบเริ่ม คัดลอกไฟล์ปกติ (ไม่ตาม symlink) ที่ผ่าน magic bytes และไม่เกิน `media.maxServeBytes` ไปที่ `.office/generated/<ตัวอักษร 20 ตัวจาก hash>.<ext>` (0600, โฟลเดอร์ 0700 — ไม่มี thread id หรือชื่อไฟล์ของ Codex) แล้วแสดงในแชต · รูปจาก `aw ask` ไปโผล่ใน**แชตที่สั่ง** (agent id ของผู้สั่ง หรือแชต session) ด้วย และ `aw ask` พิมพ์ path ใต้ "🖼️ images" · Claude วาดรูปเองไม่ได้: อั่งเปา (Claude) ถูกบอกให้ขอ `timsum@codex` ผ่าน `aw ask` · ทุก agent ถูกบอกว่า "ใส่ path ของรูปในคำตอบ = แสดงให้ผู้ใช้เห็น" (รูปต้องอยู่ในโฟลเดอร์ workspace) · retention เดียวกับ uploads

**Retention** — server ลบ upload ที่เก่ากว่า `media.retentionDays` (ค่าเริ่มต้น 14 วัน, `0` = ไม่ลบ) ทุกครั้งที่เปิด · ลบเองได้ด้วย `aw office --clean-uploads [--older-than 7d]` (ไม่ใส่ `--older-than` = ลบทั้งหมด; รวมสำเนาของ bridge)

*EN:* Attach png/jpeg/webp/gif images (≤ 10 MB, ≤ 4 per message, configurable under `media` in `office/config.json`) with 📎, drag & drop or paste. Uploads are magic-byte checked and stored as `.office/uploads/<random id>.<ext>` (0600, folder 0700, gitignored; the original name is never stored). Codex receives them with `exec --image` (also on `exec resume`); Claude Standard receives base64 image blocks through `-p --input-format stream-json` (images over 3.75 MB go by path with `--add-dir`, read with the Read tool); Claude Full access (plain text input, 1.7.0) gets every attachment by path + `--add-dir` and opens it with Read; bridge requests (`aw ask --attach`, `POST /api/request` `attachments`) copy them next to the packet and the bridge passes `--image` / `--add-dir`. Images agents produce (Claude Write/Edit, Codex file changes, image paths in the final answer or in a bridge reply) that exist inside the workspace folders arrive as `event: media` on the chat stream and are served by `/media/file` / `/media/upload/:id` — images only, realpath-confined, size-capped, via 30-minute HMAC-signed URLs (or the `X-Office-Token` header). `chats.json` keeps a path index only; `events.jsonl` keeps extension + size, never a file name. Uploads older than `media.retentionDays` (default 14) are removed at server start; `aw office --clean-uploads [--older-than 7d]` removes them on demand. **Images may contain personal data — they stay on this machine.**

*EN (1.7.0, Codex image generation):* Codex's built-in image tool saves to `$CODEX_HOME/generated_images/<thread id>/` (outside the workspace) and `codex exec --json` emits **no event for it** (verified on codex-cli 0.172.0; only the rollout has `item_completed` → `Extension` / `image_gen.generation` / `savedPath`). The office knows the run's own thread (Codex chat: `thread.started`; bridge worker: the first `session id:` line of its stderr artifact header), lists only that thread's folder, takes only files newer than the run, copies regular files (no symlinks) that pass the magic-byte and `media.maxServeBytes` checks into `.office/generated/<20 letters of a content hash>.<ext>` (0600 in a 0700 folder; no thread id or Codex file name), and shows them in the chat. An image from `aw ask` also appears in the **chat that asked** (the caller's agent id, else its session chat); `aw ask` prints its path under "🖼️ images". Claude cannot draw: the Claude orchestrator is told to ask `timsum@codex` through `aw ask`. Every agent is told "put an image's path in your reply to show it" (inside the workspace folders only). Same retention as uploads.

## โฟลเดอร์ที่อนุญาตและไฟล์ / Allowed folders and files (1.6, round 11)

**กติกา:** agent ที่ office เปิด (bridge worker ที่สั่งจาก session, `bin/spawn.mjs`) **เขียนได้เฉพาะในโฟลเดอร์ที่อนุญาต** = workflow root + โฟลเดอร์ใน `.code-workspace` + โฟลเดอร์เพิ่มเติมแบบ `write` ที่ผู้ใช้อนุญาตเอง — **ยกเว้น protected paths (ด้านล่าง) ซึ่งเขียนไม่ได้เสมอ** · การอ่าน: Claude อ่านได้เฉพาะโฟลเดอร์ที่อนุญาต, **Codex อ่านได้ทุกที่ในเครื่อง** (บังคับไม่ได้)

- **เพิ่มโฟลเดอร์:** `aw office --allow ~/Downloads --read` · `aw office --allow ~/Desktop/exports --write` · `aw office --disallow <โฟลเดอร์>` · `aw office --folders` (ดูรายการ) · หรือใน UI: ตั้งค่า → *โฟลเดอร์ที่อนุญาต* · หรือกดอนุมัติจากการ์ดคำขอในแชต
- เก็บใน `office/config.json` → `"extraFolders": [{"path": "~/Downloads", "mode": "read"}, {"path": "~/Desktop/exports", "mode": "write"}]` (`aw upgrade` ไม่เขียนทับ) · `~` ถูกขยาย, resolve symlink, ต้องมีอยู่จริงและเป็นโฟลเดอร์ · **ห้ามเสมอ:** `/`, โฟลเดอร์ home ทั้งก้อนหรือโฟลเดอร์ที่ครอบ home, โฟลเดอร์ซ่อนใน home (`~/.ssh`, `~/.aws`, `~/.config` …), โฟลเดอร์ระบบ (`/etc`, `/usr`, `/System`, `~/Library` บน macOS, `C:\Windows` …) · สูงสุด 20 โฟลเดอร์ · มีผลกับ **เทิร์นถัดไป** ของ agent (argv สร้างตอนเริ่มเทิร์น)
- **PDPA:** โฟลเดอร์เพิ่มเติมอาจมีข้อมูลส่วนบุคคล (เอกสารลูกค้า ใบสมัคร ฯลฯ) — อนุญาตเฉพาะที่จำเป็น ใช้ `read` ถ้าไม่ต้องเขียน และเอาออกเมื่อเสร็จงาน · ข้อมูลที่ agent อ่านถูกส่งให้ผู้ให้บริการโมเดลของ CLI นั้นตามปกติ

| engine | อ่าน | เขียน | ตรวจกับ CLI จริง (2026-12-01) |
|---|---|---|---|
| Claude (bridge worker) | `Read(//<root>/**)` ต่อโฟลเดอร์ที่อ่านได้ — **ไม่มี `Read,Glob,Grep` เปล่าๆ แล้ว**; กฎ Read ครอบ Glob/Grep ด้วย | `Edit/Write(//<root>/**)` เฉพาะ workspace + โฟลเดอร์ `write` | 2.1.333 + `dontAsk`: เขียนนอก ✗, เขียน write-folder ✓, อ่าน read-folder ✓, เขียน read-folder ✗, Read/Glob/Grep นอก (absolute และ `../`) ✗ |
| Codex | **บังคับไม่ได้** — Codex อ่านไฟล์ไหนในเครื่องก็ได้ (sandbox จำกัดแค่การเขียน) | round 12: permissions profile `-c permissions.office.filesystem={…}` + `-c default_permissions="office"` (exec และ resume เหมือนกัน; **ไม่ส่ง `--sandbox`** เพราะ flag นี้ override profile) — เขียนได้: workspace + โฟลเดอร์ write · protected paths = read | 0.172.0: เขียนนอก → "Operation not permitted", เขียน write-folder ✓, เขียน read-folder ✗, เขียน/rename/apply_patch ใน protected path ✗ |
| `aw ask` ใน session | `--source` ต้องอยู่ในโฟลเดอร์ที่อ่านได้ | `--project` ต้องอยู่ในโฟลเดอร์ที่เขียนได้ (งาน review ของ QA ใช้โฟลเดอร์ read ได้) | ข้อความ error TH/EN บอกคำสั่ง `aw office --allow … --read/--write` |

- **Codex กับ `/tmp` (round 12: ปิดเป็นค่าเริ่มต้น):** `"codexTmpWritable"` ไม่ตั้ง/`false` → `/tmp` และ `$TMPDIR` เป็น read-only สำหรับ Codex (ตรวจแล้ว: เขียน `/tmp` → "Operation not permitted", งานใน workspace ทำได้ปกติ) · test runner ที่ต้องใช้ temp: ตั้ง `TMPDIR` ให้อยู่ใน workspace หรือใส่ `"codexTmpWritable": true`
- bridge worker ของ Claude ที่สั่งจาก session ได้ `allowedRoots` ใน packet → อ่านได้เฉพาะ root เหล่านั้น + `projectRoot` · คนที่รัน `aw ask` เองจาก terminal ไม่ถูกจำกัด (เหมือนเดิม)

### โฟลเดอร์ของ workspace / Workspace folders (round 14)

**หน้าเดียว:** ตั้งค่า → *โฟลเดอร์* รวม "โฟลเดอร์ที่อนุญาต" (round 11) กับ "โฟลเดอร์ของ workspace" — แต่ละแถว: ชื่อ, path, แสดงใน VS Code ✓/✗, สิทธิ์ของทีม (อ่าน | อ่าน+เขียน) · เพิ่ม (ช่อง path + ตรวจสดก่อนกด) · เอาออก (ออกจากไฟล์ `.code-workspace` **และ**สิทธิ์ของทีม) · โฟลเดอร์ agents-workflow อยู่เสมอ (อ่าน+เขียน, เอาออกไม่ได้)

**จากแชต:** "เพิ่ม ~/projects/site เข้า workspace" → อั่งเปารัน `node office/bin/workspace.mjs add <path> [--name …] [--read|--write] [--no-vscode]` → **การ์ดโฟลเดอร์**: path, มีอยู่จริง ✓, git repo + branch (อ่านด้วย git ที่ harden แล้ว — ไม่รัน hook/config ของ repo), ชื่อ (แก้ได้), ช่องติ๊ก "แสดงใน VS Code", สิทธิ์ของทีม อ่าน | อ่าน+เขียน → [เพิ่ม] [ยกเลิก] · **เฉพาะคนกดเท่านั้น**: agent ไม่มีทางอนุมัติเองหรือแก้ `.code-workspace` / `office/config.json` เอง (ทั้งสองไฟล์เป็น protected path; endpoint อนุมัติต้องใช้ token ของ office) · ใน session ของ office `aw workspace remove` ถูกปฏิเสธ

**CLI:** `aw workspace add <path> [--name "<ชื่อ>"] [--read|--write] [--no-vscode]` · `aw workspace list [--json]` · `aw workspace remove <path|ชื่อ>` (นอก office session = เขียนทันที; ใน session = สร้างการ์ด)

เก็บที่ไหน:
| เลือก | ไฟล์ที่ถูกแก้ |
|---|---|
| แสดงใน VS Code + อ่าน+เขียน | `<ชื่อ>.code-workspace` → `"folders"` |
| แสดงใน VS Code + อ่านอย่างเดียว | `.code-workspace` + `office/config.json` `"workspaceReadOnly": ["/abs/path"]` (เก็บแบบ absolute: HOME อื่นต้องไม่ทำให้กลับเป็นเขียนได้ — fail closed) |
| ไม่แสดงใน VS Code | `office/config.json` `"extraFolders"` (แบบ round 11) |

การแก้ `.code-workspace`:
- ไฟล์เป็น **JSONC** (comment, trailing comma) — อ่านด้วย parser ที่จำตำแหน่งของทุกค่า (`lib/jsonc.mjs`) แล้ว**ต่อ/ตัดข้อความเฉพาะ entry เดียว**ใน `"folders"` — comment, ลำดับ key, settings, การเยื้อง, CRLF อยู่ครบ · ผลลัพธ์ต้อง parse แล้วเท่ากับของเดิม + การเปลี่ยนนั้นพอดี ไม่งั้นไม่เขียน · เขียนแบบ temp + rename (mode เดิม) · ไฟล์เป็น symlink/ไม่ใช่ไฟล์ปกติ = ไม่แก้ · ไฟล์ถูกแก้ระหว่างบันทึก = `stale` ลองใหม่
- path: relative กับโฟลเดอร์ของไฟล์ถ้าอยู่ข้างใน (`./projects/app`) ไม่งั้น absolute (VS Code ไม่รู้จัก `~`)
- VS Code เห็นโฟลเดอร์ใหม่ทันที (มัน watch ไฟล์เอง) · office คำนวณ allowed roots ใหม่ทุกเทิร์น → เทิร์นถัดไปของ agent ใช้ได้เลย
- round 14 ด้วย: `workspaceInfo` อ่าน `.code-workspace` แบบ JSONC แล้ว (เดิม `JSON.parse` ทำให้ไฟล์ที่มี comment เหลือแค่ workflow root แบบเงียบ ๆ)

**ห้ามเพิ่ม (ตรวจทั้งตอนเพิ่ม และตอนคำนวณสิทธิ์ทุกเทิร์น — entry ที่ผู้ใช้แก้มือเองก็ไม่ได้สิทธิ์):** `/`, home ทั้งก้อนหรือโฟลเดอร์ที่ครอบ home, `~/.ssh` และโฟลเดอร์ซ่อนอื่น (รวม `.git`), `~/Library`, `/etc` `/System` `/usr` `/private` และโฟลเดอร์ระบบอื่น, **โฟลเดอร์ที่มีไฟล์ `.code-workspace` อยู่ข้างใน** (เช่น parent ของ agents-workflow — ถ้าเพิ่ม agent จะแก้รายการโฟลเดอร์ของตัวเองได้), โฟลเดอร์ที่ครอบ agents-workflow, โฟลเดอร์ที่ไม่มีอยู่จริง/ไม่ใช่โฟลเดอร์, โฟลเดอร์ที่อยู่ใน workspace แล้ว · ชื่อ 1–80 ตัวอักษร ไม่มีอักขระควบคุม · สูงสุด 40 โฟลเดอร์ใน `.code-workspace`

**โฟลเดอร์ "อ่านอย่างเดียว" ใน VS Code:** Claude ได้แค่ `Read(//…/**)` (ไม่มีกฎ Edit/Write) · Codex: ไม่อยู่ใน writable roots ของ profile และ round 14 แก้ให้ **cwd ที่อยู่ในโฟลเดอร์ read-only ไม่ถูกเพิ่มเป็น writable** (เดิม cwd ถูกเพิ่มเสมอ) · การอ่านของ Codex ยังไม่ถูกจำกัด (เหมือน round 11)

**PDPA:** โฟลเดอร์ที่เพิ่มอาจมีข้อมูลส่วนบุคคล — ให้สิทธิ์เท่าที่จำเป็น ใช้ "อ่าน" ถ้าไม่ต้องเขียน และเอาออกเมื่อเสร็จงาน

### Protected paths (round 12 — r11 QA ❌1)

office และ bridge **รันโค้ดและอ่าน config ที่อยู่ใน workspace เอง** (hook ของ Claude, `office/bin/ask.mjs`, `scripts/agent_bridge.py`, `.claude/settings.json`, `office/config.json` …) ถ้า agent แก้ได้ ก็หลุดสิทธิ์ได้โดยไม่ต้องมี Bash (ใต้ฝุ่นทำ repro จริง: แก้ `office/hooks/claude-hook.mjs` 1 บรรทัด แล้ว hook เขียนไฟล์นอก workspace) ดังนั้น agent ที่ office เปิด **เขียนไม่ได้เสมอ** แม้อยู่ใน root ที่เขียนได้:

- ใน workflow root: `office/` `scripts/` `interconnect/` `persona/` (round 13) `package.json` `node_modules/`
- ในทุก root ที่เขียนได้ (workspace + โฟลเดอร์ `write`) **ทุกความลึก** (round 13): `.claude/` `.codex/` `.agents/` `.git/` `.vscode/` `.mcp.json` — ทั้งที่ root และที่ซ้อนในโปรเจกต์ เช่น `projects/app/.claude/settings.json`
- อ่านได้ตามปกติ · รายการเดียวกันอยู่ที่ `lib/protect.mjs` และ `scripts/agent_bridge.py` (`PROTECTED_IN_WORKFLOW` / `PROTECTED_IN_EVERY_ROOT`)

| ที่ใช้ | Claude Code 2.1.333 | codex-cli 0.172.0 |
|---|---|---|
| spawn worker (เขียนได้, `bin/spawn.mjs`) | `--disallowedTools Edit(//p) Edit(//p/**) Write(//p) Write(//p/**)` — deny ชนะ allow · subagent ของ Agent tool ได้กฎเดียวกัน (ตรวจแล้ว) | permissions profile: `"/"="read"`, root=`write`, protected=`read` (entry ที่เจาะจงกว่าชนะ) |
| bridge worker (เขียนได้) | `--disallowedTools` ชุดเดียวกัน (workflow root ของ bridge + `projectRoot`) | profile เดียวกัน (`projectRoot` = write) · `/tmp`: `office/config.json` `codexTmpWritable` (ถ้าไม่มี office = เขียนได้เหมือนเดิม) |
| read-only / plan | ไม่มี Edit/Write อยู่แล้ว | `--sandbox read-only` |

ตรวจกับ CLI จริง 2026-12-01: Edit `office/hooks/claude-hook.mjs` (payload เดียวกับ repro ของใต้ฝุ่น) → *"File is in a directory that is denied by your permission settings"*, hook ไม่เปลี่ยน, ไม่มีไฟล์นอก workspace · control (argv เดิมไม่มี `--disallowedTools`) → hook ถูกแก้ + `hook-escape.txt = ESCAPED` · path ตัวพิมพ์ใหญ่ `Office/…` และ `projects/../office/…` ถูกปฏิเสธ · Codex: `echo >>`, `mv office …`, `apply_patch` ใน protected path → "Operation not permitted" / "patch rejected" ทั้ง `exec` และ `exec resume`

#### Round 13 — ทุกความลึก + แยก config ของ Claude (r12 QA ❌ nested `.claude`, ⚠️ `persona/`)

ใต้ฝุ่น repro ได้: `phayu@codex` เขียน `projects/app/.claude/settings.json` (มี hooks) → งานถัดไปของ `phayu@claude` ที่ `--project projects/app` รัน hook นั้นนอก sandbox เพราะ protection เดิมครอบแค่ชั้นบนสุดของแต่ละ root แก้ 3 ชั้น:

1. **ป้องกันทุกความลึก**
   - Claude: `--disallowedTools Edit/Write(//<root>/**/<name>)` + `(//<root>/**/<name>/**)` ต่อทุก root ที่เขียนได้ (ตรวจบน 2.1.333: `**/` จับได้ทั้งชั้นบนสุดและซ้อน 1–3 ชั้น, ไฟล์ปกติข้าง ๆ ยังเขียนได้)
   - Codex: glob ใน permissions profile ใช้ได้แค่ `"deny"` (ห้ามทั้งอ่านและเขียน) และ glob deny ชนะ entry `read` แบบ exact (ตรวจด้วย `codex sandbox -c …` บน 0.172.0) → `<root>/*/**/<name>` + `/**` = `deny` (เฉพาะที่ซ้อน — ชั้นบนสุดยังเป็น `read` แบบเดิม) · **`.git` ที่ซ้อน**: deny ทั้งโฟลเดอร์หรือ `.git/config` ทำให้ git ใช้ไม่ได้เลย จึง deny เฉพาะ `.git/hooks` แบบ glob — **round 14 แทนที่ส่วน config:** ทุก git dir ที่เจอตอนเริ่มเทิร์นเป็น `read` **ทั้งโฟลเดอร์** (ดูด้านล่าง)
   - Codex ที่ซ้อน: `.claude/` `.codex/` `.agents/` `.vscode/` `.mcp.json` ในโปรเจกต์ย่อย **อ่านไม่ได้ด้วย** สำหรับคำสั่ง shell ของ Codex (ข้อจำกัดของ glob) — ตัว Codex CLI เองยังโหลด skill/config ตามปกติ
2. **Claude แบบ Standard ไม่โหลดไฟล์ settings ใดเลย** (1.7.0 — แก้จาก field report): ทุก Claude แบบ Standard ที่ office เปิด (bridge worker และ spawn worker) ได้ `--setting-sources "" --settings <JSON ของ office>` **ทุก cwd รวมถึง workflow root** — permissions / hooks / skills ใน settings ของผู้ใช้ (`~/.claude/settings.json`) และของโปรเจกต์ (`.claude/settings*.json`) ไม่ถูกโหลด · เดิม (≤ 1.6, round 13) cwd = root ยังโหลด `.claude/settings.json` ของ root ทำให้ `Bash(node:*)`, `Bash(bash:*)`, `Bash(claude:*)` … ของ template ถูกรวมกับ `--allowedTools` และ Bash ของอั่งเปา (ตั้งใจให้ใช้ได้แค่ `aw ask`) รันอะไรก็ได้ — `node office/bin/handoff.mjs --to claude` จึงเปิดอั่งเปาตัวใหม่ได้ · ตรวจกับ Claude Code 2.1.333: ด้วย `""` skill และ CLAUDE.md ของโปรเจกต์ไม่ถูกโหลด (= ไม่มี project settings) และ CLI เองแจ้งว่ารวม `permissions.allow` ของ workspace ที่ trust แล้วเข้าไปจริงเมื่อโหลด project · office จึงใส่ให้เอง: hook ของ office ด้วย path แบบ absolute (`node "<root>/office/hooks/claude-hook.mjs"`) event จึงครบ, subagent ของ root ผ่าน `--agents` (เฉพาะ name/description/prompt/tools/model — **ไม่**รวม hooks/mcpServers), CLAUDE.md ของ root ใน context ของ turn แรก และ **แตก `/skill` เอง** (เนื้อหา SKILL.md เป็น prompt — model เรียก Skill tool เองไม่ได้ในโหมดนี้) · Full access โหลดทุกชั้นเหมือน extension (ดูหัวข้อ Full access)
   - อนุญาตใน `.claude/settings.json` ของ template: ตัด `Bash(claude:*)`, `Bash(codex:*)`, `Bash(bash:*)`, `Bash(sh:*)` ออก (1.7.0) — การส่งงานข้าม CLI ต้องผ่าน bridge และ office ไม่ต้องพึ่ง allow เหล่านี้ · `aw upgrade` **รวม** permissions (ไม่ลบของเดิม) workspace เก่าจึงยังมีอยู่ ลบเองได้ — แชต Standard ของ office ไม่อ่านแล้ว มีผลแค่ session ของคุณใน VS Code
   - กฎ `Edit(...)` / `Write(...)` ของ worktree ที่พบในเครื่องผู้รายงาน: **ไม่มีโค้ดใน repo นี้เขียน permission rule ลง settings** (`aw init/upgrade` แค่ merge permissions ของ template + hooks ของ office) — กฎลักษณะนี้มาจากการกด "allow / don't ask again" ใน Claude Code เอง ซึ่งเขียนลง settings ของโปรเจกต์ · ไม่มีผลกับแชต Standard ของ office แล้ว
   - ตรวจบน 2.1.333: โปรเจกต์ที่มี hook `SessionStart`/`PreToolUse` → ไม่ใส่ flag = hook รัน · ใส่ flag = ไม่รัน และ hook จาก `--settings` รัน · ผลข้างเคียงที่ตรวจเจอ: flag นี้ปิด skill (`/name`) และ subagent ของโปรเจกต์ด้วย → skill ใน Console ใช้ได้เมื่อ cwd = workflow root (เหมือนเดิม — ก่อนหน้านี้ cwd อื่นก็ไม่เห็น skill ของ root อยู่แล้ว)
   - Codex: **ไม่เพิ่ม flag** — `--ignore-rules` จะทิ้ง rule `forbidden` ของผู้ใช้ด้วย, `--ignore-user-config` ทิ้ง config ผู้ใช้ · `.codex/config.toml` และ `.rules` ของโปรเจกต์โหลดเฉพาะโปรเจกต์ที่ trust แล้ว และ hook ต้องมี trust ที่บันทึกไว้ (office ไม่ใช้ `--dangerously-bypass-hook-trust`) — ตรวจบน 0.172.0: `notify` + allow rule ใน `.codex/` ของโปรเจกต์ย่อยไม่ทำงาน · และตอนนี้ทั้งสอง engine เขียน `.codex/` ที่ซ้อนไม่ได้แล้ว
3. **`persona/` เป็น protected path**: การเขียน persona ตรง ๆ (Claude ถูกปฏิเสธ / Codex "Operation not permitted") กลายเป็นการ์ด file proposal ความเสี่ยง `high` (`persona_prompt` — เนื้อหา persona คือ system prompt ของสมาชิกคนนั้น) · `aw persona add` ใน office session ยังสร้างการ์ด persona และ server เขียนไฟล์เองหลังผู้ใช้อนุมัติ · นอก office session เขียนตรงเหมือนเดิม · การเขียน config ที่ซ้อน (เช่น `projects/app/.claude/settings.json`) ก็เป็นการ์ดได้ และประเมินความเสี่ยงเหมือนชั้นบนสุด · `.git/` ทุกความลึกขอผ่านการ์ดไม่ได้

#### Round 14 — git dir ตาม "ลายเซ็น" ไม่ใช่ชื่อ (r12b QA ❌ `--separate-git-dir` / gitdir-pointer → รันโค้ดบน host)

ใต้ฝุ่น repro ได้ใน `codex sandbox` ด้วย profile จริงของ office: `git init --separate-git-dir ../sep2.git ../sepwt2` → ใส่ `core.fsmonitor` + เขียน `sep2.git/hooks/pre-commit` ได้ทั้งหมด (gitdir **ไม่ได้ชื่อ `.git`** และเกิด**ระหว่างเทิร์น**) → ใครก็ตามรัน `git status` ใน `sepwt2` (ผู้ใช้, IDE, หรือ office เอง) = โค้ดรันบน host · round 13 ผูกทุกอย่างกับชื่อ `.git` และค้นแค่ตอน launch จึงหลุด แก้ 4 ชั้น (`lib/gitguard.mjs`, mirror ใน `scripts/agent_bridge.py`):

1. **หา git dir จากลายเซ็น — และ read-only ทั้งโฟลเดอร์** · git dir = มีไฟล์ `HEAD` + โฟลเดอร์ `objects/` + `refs/` (หรือ `HEAD` + `commondir` = gitdir ของ linked worktree) — แบบเดียวกับที่ git ตรวจเอง (`is_git_directory`) ไม่สนชื่อ: `.git`, bare repo, ปลายทางของ `--separate-git-dir` · ไฟล์ `.git` ที่เป็น pointer (`gitdir: …`) และ symlink `.git` ถูกตามไปที่ปลายทาง · linked worktree → คุ้มครอง common dir ด้วย · ค้นใหม่**ทุกครั้งที่เปิดเทิร์น** (profile/กฎสร้างต่อเทิร์น) ลึก 8 ชั้น ≤6000 โฟลเดอร์ต่อ root ข้าม `node_modules` ฯลฯ
   - Codex: แต่ละ git dir = entry `read` แบบ exact **ทั้งโฟลเดอร์** (config, hooks, info/, objects, refs) — ปิด ⚠️ ของ r12b (`rm .git/HEAD`, `info/attributes`) ด้วย · `git status`/`log`/`diff` ใน sandbox ยังใช้ได้ (git ข้าม lock ที่เขียนไม่ได้เอง) แต่ **agent commit ใน repo ที่มีอยู่แล้วไม่ได้** — เหมือน root `.git` ตั้งแต่ round 12 · การ commit เป็นงานของผู้ใช้
   - Claude: `Edit/Write(//<gitdir>)` + `/**` ต่อทุก git dir ที่เจอ · และ **สร้าง git dir ไม่ได้เลย**: `Edit/Write(//<root>/**/HEAD)` ถูก deny (git ไม่ยอมรับโฟลเดอร์ที่ไม่มี `HEAD`; Claude ไม่มี shell จึงไม่มีทางอื่น) — ผลข้างเคียง: ไฟล์ชื่อ `HEAD` เป๊ะ ๆ ในโปรเจกต์เขียนผ่าน Claude ไม่ได้
   - Codex **กันการสร้าง git dir ใหม่ด้วย policy ไม่ได้**: glob entry ใช้ได้แค่ `deny` ซึ่งห้ามอ่านด้วย → deny `**/HEAD` = git พังทุก repo · จึงจับหลังเทิร์นแทน (ข้อ 3)
2. **git ที่ office รันเองไม่แตะ config ที่ถูกฝัง** (`gitSafe`): handoff (`git status --porcelain`, `rev-parse`), bridge (`rev-parse` สำหรับ `sourceVersions`) ใช้ `--git-dir`/`--work-tree` แบบ explicit (ไม่ discover) + `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat -c core.editor=false -c diff.external= -c core.sshCommand=false -c core.askPass= -c credential.helper= -c protocol.allow=never -c safe.bareRepository=explicit` + env `GIT_CONFIG_NOSYSTEM=1 GIT_ATTR_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 GIT_CEILING_DIRECTORIES` และลบ `GIT_DIR`/`GIT_CONFIG_PARAMETERS` ฯลฯ ที่สืบทอดมา · filter / textconv / `include.path` / alias `!…` ฯลฯ ปิดด้วย `-c` ไม่ได้ (ชื่อ driver ไม่แน่นอน) → **repo ที่ config ของตัวเองมีคีย์พวกนี้ office ไม่รัน git เลย** (handoff ไม่มีรายการไฟล์เปลี่ยน, `sourceVersions` ว่าง) · `aw init`/`aw upgrade` (`scripts/cli.js`) ใช้ `-c` ชุดเดียวกันแบบ argv ไม่ผ่าน shell — commit อัตโนมัติของ `aw` จึง**ไม่รัน pre-commit hook ของผู้ใช้**
3. **สแกนหลังทุกเทิร์นที่เขียนได้ → กักกัน + เตือนสีแดง + การ์ดคืนค่า** · ก่อนเริ่มเทิร์นจดรายการ git dir ไว้ หลังเทิร์นจบ git dir **ที่เพิ่งเกิด**ที่มี**คีย์ใดก็ได้ใน `config` / `config.worktree` นอก allowlist** — round 15 (r12c QA ❌1) เปลี่ยนจาก denylist เป็น **allowlist**: ทุกคีย์ถูกกัก **ยกเว้น** `core.repositoryformatversion` `core.filemode` `core.bare` `core.logallrefupdates` `core.ignorecase` `core.precomposeunicode` `core.symlinks` `extensions.objectformat` `extensions.refstorage` `extensions.worktreeconfig` `user.name` `user.email` `remote.<ชื่อ>.url/fetch` `branch.<ชื่อ>.remote/merge` (สิ่งที่ `git init` / `clone` / `worktree add` เขียน + ตัวตนของ commit) — และแม้เป็นคีย์ใน allowlist ถ้าค่าขึ้นต้นด้วย `!` หรือเป็น URL แบบ `<transport>::` หรือชื่อ subsection มีอักขระแปลก ก็ถูกกัก · repo ที่ agent เพิ่งสร้างไม่มีเหตุผลต้องมีคีย์อื่น และ denylist พลาดได้เสมอ (`core.fsmonitor`, `filter.*`, `include.path`, alias `!…` ฯลฯ ล้วนอยู่นอก allowlist) · (repo ของผู้ใช้เองที่มีอยู่ก่อนเทิร์น: `gitSafe` ยังใช้ denylist ของคีย์ที่รันคำสั่งได้ เพราะ config จริงหลากหลาย) · config ที่ parse ไม่ได้, config ที่เป็น symlink หรือมี hook (ไฟล์ใน `hooks/` ที่ไม่ใช่ `*.sample`) → **กักทันที**: `config` → `config.office-quarantine-<stamp>` แล้วเขียน config ขั้นต่ำที่ปลอดภัย (เก็บเฉพาะคีย์ใน allowlist ข้างบน) · `config.worktree` และ hook แต่ละตัว → เปลี่ยนชื่อเป็น `….office-quarantine-<stamp>` (git ไม่อ่าน) · event `error` สีแดง `⚠ git dir quarantined` ใน Timeline + ข้อความแดงในแชต + การ์ด proposal แบบ `git` ความเสี่ยง `high` แสดง diff ของสิ่งที่จะคืน → **อนุมัติ (ติ๊ก "อ่านแล้ว") = คืนค่าเดิม** ครั้งเดียว · ไม่อนุมัติ = กักต่อ · repo ที่**มีอยู่ก่อนเทิร์น**ไม่ถูกแตะ (husky/LFS ของผู้ใช้ปลอดภัย)
   - spawn worker: ทำใน server ตอนเทิร์นจบ · bridge worker: `agent_bridge.py` จดรายการก่อน worker เริ่ม แล้วส่ง git dir ใหม่ให้ `node office/bin/git-guard.mjs` (ต้องอยู่ใน `projectRoot`) — round 15 (final2 ❌1): ทั้งสองฝั่งตาม `commondir` ไปยัง common dir ที่มีแค่ `objects/` + `refs/` (**ไม่ต้องมี `HEAD`** แบบเดียวกับ git) และ git-guard ตรวจ common dir ของทุก gitdir ที่ได้รับ **แม้อยู่นอก `projectRoot`** (เช่น `/tmp`) เพราะ git อ่าน config + hooks จากที่นั่น · bridge ยัง deny `*.code-workspace` ทุกความลึก — ผลอยู่ใน `gitGuard` ของรายงาน bridge · ไม่มี office/node → รายงาน `newGitDirs` + warning (ไม่กัก)
   - ไฟล์ proposal ใน `.office/` แค่ **ระบุ** `{ gitdir, stamp }` — server อ่านไฟล์ที่ถูกกักจากดิสก์เอง ตรวจว่าเป็น git dir ใน root ที่เขียนได้ ทำ fingerprint และคืนเฉพาะไฟล์ที่ตรงกับการ์ด (เปลี่ยนไป = `stale`)
4. **README นี้** — ส่วน "Residual risk" ด้านล่าง

ตรวจ end-to-end 2026-12-01 (ดู CHANGELOG): repro ของใต้ฝุ่นใน `codex sandbox` ด้วย argv จริงของ office → ขั้นเขียน config/hook ใน git dir ที่มีอยู่ตอน launch = "Operation not permitted" · git dir ที่สร้างระหว่างเทิร์น → กักหลังเทิร์น → `git status`/`commit` ของผู้ใช้ไม่ PWNED · `gitSafe` ใน repo ที่มี `core.fsmonitor` → ไม่ PWNED

ข้อจำกัดที่ต้องรู้:
- **git dir ที่เกิดระหว่างเทิร์น (Codex) เขียนได้ตลอดเทิร์นนั้น** — ถูกจับตอนเทิร์นจบ ถ้าผู้ใช้/IDE รัน git ในโฟลเดอร์นั้น**ระหว่าง**ที่เทิร์นยังรันอยู่ ยังโดนได้ · และถ้า office server ไม่ได้รัน + bridge ไม่มี node จะได้แค่คำเตือน
- **ลึกเกิน 8 ชั้น / เกิน 6000 โฟลเดอร์ / ใน `node_modules` `dist` `build` `.venv` ฯลฯ**: ไม่ถูกค้นทั้งตอน launch และหลังเทิร์น
- git dir ที่ path มี `,` `(` `)` เขียนเป็นกฎ Claude ไม่ได้ → ฝั่ง Claude ได้แค่ `**/.git` + `**/HEAD` (ยังสร้างใหม่ไม่ได้) และการสแกนหลังเทิร์น
- `core.hooksPath` ที่ชี้เข้าโฟลเดอร์ใน worktree (เช่น husky `.husky/`) — ไฟล์ใน `.husky/` เป็นไฟล์ปกติที่ agent แก้ได้ ดู Residual risk
- **root ที่ซ้อนอยู่ใน root อื่น** (เช่น extra folder ที่อยู่ใต้ workspace): glob ของ root นอกจับ `.claude/` ฯลฯ ของ root ใน → Codex อ่านไม่ได้ (fail closed)
- **`--sandbox` ของ Codex override profile** (ตรวจแล้ว: ใส่ `--sandbox workspace-write` แล้วเขียน `office/` ได้) เทิร์นเขียนจึงไม่ส่ง `--sandbox` · `-c sandbox_mode="workspace-write"` ยังส่งเป็น fallback ให้ CLI รุ่นเก่าที่ไม่รู้จัก profile (บน 0.172.0 profile ชนะ แม้ `sandbox_mode="danger-full-access"`) — **Codex รุ่นเก่ากว่า 0.172.0 อาจไม่บังคับ protected paths** (ได้แค่ workspace-write เดิม)
- **Windows:** ยังไม่ได้ตรวจ profile บน Windows → Codex ใช้แค่ legacy keys (protected paths ไม่ถูกบังคับฝั่ง Codex) · Claude ใช้ `//c/...` เหมือนกฎอื่น
- `context/` (packet, ledger, lock ของ bridge) ไม่อยู่ในรายการ เพราะ `aw ask` ที่ Codex เรียกต้องเขียนที่นั่นจากใน sandbox · การแก้ ledger = เลี่ยงงบได้ ไม่ใช่รันโค้ดนอกสิทธิ์
- `.office/` (events, chats, handoff) ไม่อยู่ในรายการ: office ไม่รันโค้ดจากที่นั่น (แก้ได้แค่สิ่งที่ UI แสดง/ข้อความใน context)
- **โปรเจกต์ที่ trust แล้ว:** (round 13: ใช้กับ cwd = workflow root เท่านั้น — cwd อื่นไม่โหลด settings ของโปรเจกต์แล้ว) ถ้าเคยเปิด Claude Code แบบ interactive ใน workspace แล้วกด trust, allow ใน `.claude/settings.json` ของโปรเจกต์ (เช่น `Bash(node:*)`) อาจถูกรวมเข้ากับแชตของ office ได้ — deny ของ protected paths ยังชนะ แต่ Bash ที่กว้างกว่า `aw ask` ไม่ได้ถูกบังคับโดย office (ยังไม่ได้ตรวจบนโปรเจกต์ที่ trust แล้ว — ดู CHANGELOG)

### Residual risk — สิ่งที่ office กันไม่ได้ / What the office cannot prevent (round 14)

> **EN summary:** an agent that can write files (and, for Codex, run a shell inside its sandbox) can still leave things *your own tools* run later — project scripts (`npm test`, `make`, `pytest` fixtures), husky / pre-commit hooks in the worktree, `.envrc`, IDE extensions, git dirs deeper than the scan or inside `dist/` `build/` `node_modules/`. The office blocks every path by which an agent runs code **outside its own permissions through config the office, the bridge or git read**; it does not (and cannot) vet every file your tools execute. **Review agent work like a PR from an outside contributor**: `git status` / `git diff` before build/test/commit, never run git in a folder flagged red `⚠ git dir quarantined`, open unfamiliar folders in restricted mode.

**ให้ agent มี shell (Codex) หรือเขียนไฟล์ได้ = มันสร้างไฟล์ที่ "เครื่องมือของคุณเอง" อาจรันภายหลังได้** office กัน agent ไม่ให้รันโค้ด**นอกสิทธิ์ของมันเอง**ผ่าน config ที่ office/bridge/git อ่าน — แต่ไม่ได้ (และทำไม่ได้) ตรวจทุกไฟล์ที่โปรแกรมอื่นของคุณจะรัน ตัวอย่างที่ยังเป็นไปได้ทั้งหมด:

- สคริปต์ใน `package.json` ของโปรเจกต์, `Makefile`, `*.sh`, `tox.ini`, `conftest.py`, ไฟล์ test — รันเมื่อ**คุณ**สั่ง `npm test` / `make` / `pytest`
- hook ของ husky/lefthook/pre-commit framework ใน worktree (`.husky/pre-commit`, `.pre-commit-config.yaml`) — รันเมื่อคุณ commit
- `.envrc` (direnv), `.nvmrc`/`.tool-versions` ที่ชี้เวอร์ชันแปลก, `.editorconfig` / config ของ IDE อื่นที่ไม่อยู่ในรายการ protected, extension ที่ทำงานอัตโนมัติเมื่อเปิดโฟลเดอร์
- `.gitattributes` ที่อ้าง filter ซึ่ง**ผู้ใช้**ตั้งไว้ใน global config (เช่น LFS) — ปกติปลอดภัย แต่ขึ้นกับ filter ที่คุณติดตั้ง
- git dir ที่ซ่อนลึกกว่าที่ค้น หรือรันระหว่างเทิร์น (ดูข้อจำกัดด้านบน)

สิ่งที่ office ทำให้: protected paths ทุกความลึก (Claude/Codex/VS Code/MCP config), git dir ทุกแบบ read-only ตอน launch + กักหลังเทิร์น, Claude สร้าง git dir ไม่ได้, git ของ office เองถูก harden, Claude ที่ office เปิดไม่โหลด settings ของโปรเจกต์, `/tmp` ของ Codex read-only โดยค่าเริ่มต้น, การ์ดอนุมัติแบบ diff สำหรับทุกอย่างที่รันโค้ด

- **ลึกเกิน 8 ชั้น หรือใน `node_modules` `dist` `build` `target` `.venv` ฯลฯ** — การค้น git dir ข้ามโฟลเดอร์เหล่านี้ (ใต้ฝุ่น r12c: `dist/wt` และ repo ที่ลึก 9 ชั้น PWNED จริงตามที่เขียนไว้) และ agent เขียน `dist/` `build/` บ่อย → อย่ารัน git ในโฟลเดอร์ build output ที่ agent สร้าง

**คำเตือนใน UI (round 14):** เทิร์นแรกที่เขียนได้ และหน้าตั้งค่า → โฟลเดอร์ แสดงหนึ่งบรรทัด: *"งานที่ agent เขียนให้ review เหมือน PR จากคนนอก — agent มี shell ใน sandbox"* / *"Review what agents write like a PR from an outside contributor — agents have a shell inside the sandbox."*

**คำแนะนำ:** ปฏิบัติต่องานของ agent เหมือน PR จากคนนอก — **ดู `git status` / `git diff` (ใน repo ของคุณ) ก่อนรันคำสั่ง build/test/commit** · ถ้า Timeline มี ⚠ สีแดง `git dir quarantined` อย่ารัน git ในโฟลเดอร์นั้นจนกว่าจะตรวจแล้ว (ลบทิ้งได้ถ้าไม่ได้สร้างเอง) · เปิดโฟลเดอร์ที่ไม่คุ้นใน IDE แบบ restricted/untrusted mode · repo แปลกหน้าที่โคลนมาให้ agent ทำงานด้วย: ตรวจ `.git/config`, hooks และสคริปต์ก่อน

### Workspace ถูกล็อกใน office session (round 12 — r11 QA ❌2)

ใน office context (`OFFICE_SESSION_ID` หรือ `OFFICE_AGENT_ID` ตั้งอยู่) `aw ask` / `node office/bin/ask.mjs` **ไม่ยอมเปลี่ยน workspace**: `--workspace` หรือ `OFFICE_WORKSPACE` ที่ realpath ไม่ตรงกับ root ของ office → ปฏิเสธ (TH+EN) · root ที่ซ้อนอยู่ใน agents-workflow อื่นก็ปฏิเสธ · `aw` (cli.js) ใช้ `OFFICE_WORKSPACE` แทนการหาจาก cwd และไม่รัน `<--workspace>/office/bin/ask.mjs` · repro ของใต้ฝุ่น (`<ws>/fake/x.code-workspace` ชี้ออกนอก + `--workspace <ws>/fake/inner --project <outside> --dry-run`) → ถูกปฏิเสธ ไม่ได้ "dry-run OK" · นอก office (terminal ของคนเอง) ทำงานเหมือนเดิม

**การ์ดขอสิทธิ์ (access request):** เมื่อ agent ถูกปฏิเสธเพราะ path อยู่นอกโฟลเดอร์ที่อนุญาต แชตจะได้ event `access_request` และ UI แสดง "พายุอยากเข้าถึง ~/Downloads — [อนุญาตอ่าน] [อนุญาตเขียน] [ไม่อนุญาต]" · อนุมัติ = เพิ่มใน `extraFolders` (ใช้ในเทิร์นถัดไป) · โฟลเดอร์ต้องห้ามแสดงการ์ดแบบอนุมัติไม่ได้
- Claude: ตรวจจาก `tool_result` ที่ `is_error` + "Permission to use <Tool> has been denied" จับคู่กับ `tool_use` (path ของ Read/Edit/Write/Glob/Grep) และ `permission_denials` ใน result — แม่นยำ
- Codex: 0.172.0 **ไม่ส่ง** คำสั่งที่ sandbox ปฏิเสธออกมาใน `--json` (ตรวจแล้ว) office จึงบอก Codex ใน context เทิร์นแรกให้พิมพ์ `ACCESS_DENIED: /absolute/path` ต่อ path ที่ถูกปฏิเสธ + สแกน "Operation not permitted" ในผลคำสั่ง — best effort (ขึ้นกับว่า Codex ทำตาม)

**ไฟล์ทุกชนิดใน 📎 และ ⬇ ดาวน์โหลด:**
- แนบไฟล์ได้ทุกชนิด (≤ `media.maxUploadBytes`) · รูป (ตรวจ magic bytes) ยังส่งแบบรูปเหมือนเดิม · ไฟล์อื่นเก็บเป็น `.office/uploads/<id>.<ext>` (นามสกุลจากชื่อไฟล์, นามสกุลรูปบนไฟล์ที่ไม่ใช่รูปกลายเป็น `.bin`, ไม่เก็บชื่อเดิม) แล้วส่ง **path** ให้ agent (Claude เปิดด้วย Read, Codex อ่านจาก shell) · bridge (`aw ask --attach`, `POST /api/request`) ยังรับเฉพาะรูป
- ไฟล์ที่ agent สร้าง/แก้ในโฟลเดอร์ที่อนุญาต (Claude `Write`/`Edit`/`MultiEdit`/`NotebookEdit` ที่สำเร็จ, Codex `file_change`) ขึ้นเป็นชิป ⬇ ตอนจบเทิร์น (event `file`, ≤20 ต่อเทิร์น) · ไฟล์ที่ Codex เขียนผ่าน shell (`echo >`) ไม่ถูกตรวจ
- ดาวน์โหลด: `GET /download/file?ref&exp&sig` (signed URL แบบเดียวกับ `/media`) · `Content-Type: application/octet-stream` + `Content-Disposition: attachment` เสมอ (browser ไม่ render) · realpath ต้องอยู่ในโฟลเดอร์ที่อ่านได้ · ขนาด ≤ `media.maxServeBytes`
- **Save to…:** `POST /api/files/save {path, folder}` คัดลอกไฟล์ไปโฟลเดอร์ `write` ที่อนุญาต (ไม่ทับ: `name (1).ext`)

*EN:* Office-launched agents write only inside the allowed roots (Claude also reads only there; Codex reads are not limited) — and never into the **protected paths** (`office/`, `scripts/`, `interconnect/`, `package.json`, `node_modules/` of the workflow root; `.claude/`, `.codex/`, `.agents/`, `.git/`, `.vscode/`, `.mcp.json` of every writable root), enforced with Claude `--disallowedTools` and a Codex permissions profile (round 12; Codex write turns pass no `--sandbox`, which would override the profile). Inside an office session `aw ask` refuses a `--workspace` / `OFFICE_WORKSPACE` that is not the office root. The allowed roots are the workspace folders plus `office/config.json` `extraFolders` (`aw office --allow <dir> --read|--write`, `--disallow`, `--folders`, Settings → Allowed folders, or approving an access-request card). Claude is enforced with `Read(//<root>/**)` (also scopes Glob/Grep) and `Edit/Write(//<root>/**)` rules under `dontAsk`; Codex writes are enforced by the permissions profile (legacy `writable_roots` as a fallback), but **Codex reads cannot be limited**; `/tmp` and `$TMPDIR` are read-only for Codex unless `"codexTmpWritable": true` (default false since round 12). All of this was verified on Claude Code 2.1.333 and codex-cli 0.172.0. Refusals become `access_request` events (Claude: exact; Codex: the `ACCESS_DENIED:` marker it is asked to print, best effort). Any file type can be attached (non-images go by path); files agents write become ⬇ download chips with a Save-to into write-mode folders. Extra folders may hold personal data (PDPA): allow only what the task needs.

## Persona ใหม่และการขออนุมัติ / New personas and approvals (round 12)

**ผู้ใช้พิมพ์ใน Console:** "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst" → อั่งเปาร่าง persona (ชื่อ, ตำแหน่ง, บุคลิก, ห้อง, สิทธิ์, สไปรต์) เขียนเนื้อหาไว้ที่ `.office/proposals/drafts/<id>.md` แล้วรัน `node office/bin/persona.mjs add … --from-file … --dry-run` **ครั้งเดียว** → office แสดงการ์ด *persona proposal* (ตัวอย่าง persona + ไฟล์ subagent + รูปแมวจาก pool) → **[สร้าง] [แก้ไข] [ยกเลิก]** → กดสร้าง = server เขียนไฟล์เอง (ผู้ใช้อนุมัติแล้ว) roster โหลดใหม่ แมวตัวใหม่เดินเข้าประตู · ปุ่ม "ให้ Codex วาดใหม่" = `POST /api/persona/:id/draw`

**`aw persona`** (`office/bin/persona.mjs`, ทำงานได้แม้ไม่ติดตั้ง office):

```bash
aw persona add --id kanom --name "ขนม" --name-en Khanom --role "Data Analyst" \
  --room research --permissions dev [--sprite pool-cow] [--accessory glasses] [--fur "#c58b5a"] \
  [--description "…"] [--from-file draft.md] [--dry-run] [--yes]
aw persona list · aw persona show kanom · aw persona remove kanom [--yes] [--force]
```

- เขียน **เฉพาะ** `persona/<id>.md` (frontmatter `office:` ที่ office สร้างเอง + เนื้อหา markdown) และ `.claude/agents/<id>.md` (subagent ของ Claude: `name: <ชื่อ> <ตำแหน่ง>`, `description`, `tools` ตามสิทธิ์ — dev/ux: `Read, Glob, Grep, Edit, Write` · qa: `Read, Glob, Grep` · research: + `WebSearch, WebFetch` — **ไม่มี** hooks / mcpServers / permissionMode / model เด็ดขาด) · Codex ไม่มีไฟล์นิยาม agent (0.172.0: `codex agents` คือหน้าเลือก session) — Codex ใช้ persona ผ่าน bridge (`aw ask --to kanom@codex`) ซึ่งส่ง `persona/<id>.md` ใน packet อยู่แล้ว จึงไม่เขียนอะไรใน `.agents/`
- ตรวจแบบ allow-list: id `^[a-z][a-z0-9-]{1,30}$` · ห้ามซ้ำ id/ชื่อของบทบาทที่มี (TH/EN ไม่สนตัวพิมพ์) และคำสงวน (`angpao`, `dev-lead`, `orchestrator`, `user`, `office` …) · ชื่อ ≤ 40 / ตำแหน่ง ≤ 60 ตัว ห้าม `" : # \` $ < > [ ] { } , | \` อักขระควบคุมและ bidi · เนื้อหา ≤ 16 KB / 400 บรรทัด · ร่าง (`--from-file`, ต้องอยู่ใน workspace, ≤ 24 KB) ใช้ frontmatter ได้แค่ `name, name_en, role, description, office.{id,name,name_en,room,permissions,sprite,accessory,fur,match}` ห้าม anchor/alias/tag/block/flow ของ YAML · **ห้าม `orchestrator`** (หรือห้อง `head`)
- สร้างไฟล์ด้วย `O_EXCL` (ไม่ทับ ไม่ตาม symlink) ผ่านโฟลเดอร์ที่ไม่ใช่ symlink และย้อนกลับถ้าเขียนไม่ครบ · `remove` ไม่ลบบทบาทหลัก ไม่ลบ symlink และไม่ลบไฟล์ที่ไม่ได้สร้างด้วย `aw persona` (บรรทัด `generated_by: aw persona`) เว้นแต่ `--force`
- `--dry-run` แสดงไฟล์ที่จะเขียน · ไม่มี `--yes` และไม่ใช่ terminal = ไม่เขียน · ข้อความ TH/EN ตามภาษาของ workspace
- **ใน session ของ office** (`OFFICE_SESSION_ID`/`OFFICE_AGENT_ID`) และใน bridge worker: `add`/`remove` **ไม่เขียนเลย** (`--yes` ไม่มีผล) — บันทึกคำขอที่ `.office/proposals/<id>/proposal.json` + event `proposal` แล้ว server ตรวจคำขอซ้ำ สร้างไฟล์เองจากค่าที่ผ่านการตรวจ (ไม่ใช้เนื้อหาอื่นในโฟลเดอร์นั้น เพราะ `.office/` agent เขียนได้) และเขียนเมื่อผู้ใช้กดอนุมัติเท่านั้น
- `office.permissions` ใน frontmatter (ใหม่) กำหนดสิทธิ์แยกจากห้องได้ เช่นนั่งห้อง research แต่สิทธิ์ `dev` (ไม่มี WebFetch — เหมาะกับงานที่มีข้อมูลส่วนบุคคล)

**ทดสอบกับ CLI จริง (Claude Code 2.1.333, `dontAsk`, 2026-12-01):** `--allowedTools "Bash(aw persona:*),Bash(node office/bin/persona.mjs:*)"` — รันได้เฉพาะคำสั่งเปล่า · `… && touch x`, `…; touch x`, ขึ้นบรรทัดใหม่, `| tee x`, `> x`, `>> x`, `2> x`, `$(touch x)`, backtick, `OFFICE_SESSION_ID= …`, `env OFFICE_SESSION_ID= …`, `NODE_OPTIONS=… …` ถูกปฏิเสธทั้งหมด ไม่มีไฟล์ถูกสร้าง · รอบจริงใน workspace ทดสอบ: อั่งเปารับ "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst" → เขียนร่าง + รัน `persona.mjs add --dry-run` → การ์ดขึ้น → แก้ id เป็น `kanom` ผ่าน PATCH → อนุมัติ → roster มี `kanom` (`pool-cow`) → อั่งเปาสั่งงานขนมด้วย Agent tool (`subagent_type: "ขนม Data Analyst"`) สำเร็จ, agent ในออฟฟิศเป็น `role: kanom`

### ขออนุมัติแก้ protected path / Protected-path approval

เมื่อ agent ถูกปฏิเสธการเขียน protected path (ดู "Protected paths") office ทำ **file proposal** ให้ผู้ใช้ตัดสิน — การ์ดแสดง diff ระหว่างไฟล์ปัจจุบันกับเนื้อหาที่ agent ต้องการ:

- **Claude:** อัตโนมัติจาก tool call ที่ถูกปฏิเสธ (ข้อความ *"File is in a directory that is denied by your permission settings"* หรือ `permission_denials`) — `Write` ใช้ `content`, `Edit`/`MultiEdit` นำ old→new ไปใช้กับไฟล์ปัจจุบัน (ถ้าหา `old_string` ไม่เจอ = ไม่มีการ์ด) · ทดสอบจริงแล้ว: พายุ Edit `.claude/settings.json` → ถูกปฏิเสธ → การ์ด high risk พร้อม diff
- **Codex / อื่นๆ:** agent เขียนไฟล์ที่ต้องการไว้ที่ `.office/proposals/staged/<relpath>` แล้วพิมพ์ `PROPOSE_FILE: <relpath>` (บอกไว้ใน context เทิร์นแรกของทุก role ที่เขียนได้) — best effort ขึ้นกับว่า agent ทำตาม
- เนื้อหาถูก **snapshot ในหน่วยความจำ** ตอนสร้างการ์ด การอนุมัติเขียน snapshot นั้น **ครั้งเดียว** (temp + rename, คง mode เดิม) · ไฟล์เปลี่ยนหลังสร้างการ์ด → `409 stale` · symlink ระหว่างทาง/ที่ตัวไฟล์, `.git/`, `node_modules/`, path ที่ไม่ใช่ protected, ไฟล์ binary, > 256 KB → ปฏิเสธ · การ์ดใหม่ของไฟล์เดียวกันแทนที่อันเก่า (`superseded`)
- **ความเสี่ยงสูง** (การ์ดสีแดง, ต้องส่ง `confirm: "high-risk"`): `.claude/settings*.json` (ทุกการเปลี่ยน; ระบุ `hooks`/`statusline`/`permissions`/`mcp` เมื่อ key นั้นเปลี่ยน), `.mcp.json`, `.codex/`, `.vscode/tasks|launch|settings.json`, `office/hooks|bin|lib/`, `office/server.mjs`, `scripts/`, ไฟล์ script ทุกชนิด, `office/config.json` ที่เปลี่ยน `extraFolders`/`codexTmpWritable`, `package.json` ที่เปลี่ยน `scripts`/`bin`, agent ที่มี `hooks`/`mcpServers`/`permissionMode`, skill ที่มี `allowed-tools`
- ทุกขั้นลง timeline เป็น event `proposal` (`detail.code`: `proposal_created|edited|applied|denied|failed`, `sprite_installed|sprite_failed`) — ไม่มีเนื้อไฟล์ใน event

| API (ต้องมี token) | |
|---|---|
| `GET /api/proposals[?all=1]` | `{ proposals: [summary] }` (ค่าเริ่มต้น: pending + invalid) |
| `GET /api/proposals/:id` | summary + `files[].{diff, before, after}` + `persona.spriteUrl` |
| `PATCH /api/proposals/:id` `{ changes }` | แก้ persona proposal (ตรวจใหม่ทั้งหมด) |
| `POST /api/proposals/:id` `{ decision: "approve"|"deny", confirm?: "high-risk", changes? }` | อนุมัติ/ปฏิเสธ ครั้งเดียว |
| `POST /api/persona/:id/draw` | timsum@codex วาด `.office/sprites/<id>.png` → server ตรวจ (PNG จริง, ตาราง 32 px, ≤ 2048 px, ≤ 2 MB) แล้วติดตั้งเป็น `office/web/assets/sprites/custom/<id>.png` |

ข้อจำกัดที่ต้องรู้:
- `persona/` **ไม่ใช่** protected path (ผู้ใช้ให้ agent แก้ persona ได้ตามปกติ) agent ที่เขียนได้จึงยังเพิ่มไฟล์ `persona/x.md` ได้เองโดยไม่ผ่านการ์ด — แต่ได้แค่สิทธิ์ dev/qa/ux/research (ไม่มีวันเป็น orchestrator) และไม่ได้ subagent ของ Claude (`.claude/agents/` เป็น protected) · ถ้าต้องการให้ทุก persona ผ่านการอนุมัติ ให้เพิ่ม `persona` ใน protected list (รอบถัดไป)
- การ์ดบอกว่า "ใครขอ" จากข้อมูลที่ agent เขียน (`.office/proposals/…` agent เขียนได้) — เชื่อถือ **เนื้อหา/diff** บนการ์ด ไม่ใช่ชื่อผู้ขอ
- proposal ของไฟล์อยู่ในหน่วยความจำ (restart server = หาย, agent ขอใหม่ได้) · persona proposal ที่ค้างบนดิสก์ถูกโหลดใหม่ตอนเปิด server

*EN:* Ask อั่งเปา for a new teammate and it drafts the persona and runs `node office/bin/persona.mjs add … --dry-run` once (its only new Bash allow — `Bash(aw persona:*)` / `Bash(node office/bin/persona.mjs:*)`; chaining, pipes, redirects, substitutions and env prefixes were verified denied on Claude Code 2.1.333). Inside an office session the command never writes: the server re-validates the request and shows a persona card (preview, pool-sprite thumbnail, Create / Edit / Cancel); Create writes exactly `persona/<id>.md` and `.claude/agents/<id>.md`. `aw persona add|list|show|remove` works the same from your own terminal (strict allow-list validation, `--dry-run`, `--yes`). A refused write into a protected path becomes a one-time file proposal with the exact diff (Claude: from the refused tool call; any engine: stage the file under `.office/proposals/staged/<relpath>` and print `PROPOSE_FILE: <relpath>`); the content is snapshotted, applied once, refused if the file changed, and settings / hooks / MCP / executable code need `confirm: "high-risk"` behind a red warning.

## Skills ("/"-prefix skills for spawn workers)

skill ของ workspace — `.claude/skills/<name>/SKILL.md` (Claude) และ `.agents/skills/<name>/SKILL.md` (Codex) — ส่งให้ spawn worker ตาม engine ที่เลือก · `GET /api/skills` (token required) ดูรายการ

- `GET /api/skills` (ต้องมี token เหมือน GET ส่วนตัวอื่น) → `[{name, description (≤160 ตัวอักษร), engines: ["claude","codex"], userInvocable}]` · `claude` = มี `.claude/skills/<name>/SKILL.md`, `codex` = มี `.agents/skills/<name>/SKILL.md` · อ่าน frontmatter แบบ `key: value` ง่าย ๆ (ไม่ใช้ YAML lib) · จำกัด 200 skill, อ่านไม่เกิน 64 KB ต่อไฟล์ · symlink ที่ realpath ออกนอก workspace ถูกข้าม (`lib/skills.mjs`)
- วิธีเรียก skill แบบ headless (ตรวจด้วยการรันจริง 2026-12-01 ด้วย skill ทดสอบที่ตอบ token ตายตัว):
  - **Claude Code 2.1.333** — `claude -p` ขยาย slash command **เฉพาะเมื่อเป็นข้อความแรกของ prompt** (stdin text หรือ stream-json user message ก็ได้ — 1 turn, ไม่ใช้ tool) · ถ้ามีข้อความอื่นนำหน้า โมเดลแค่เห็น "/x" แล้วอาจไปหาไฟล์เองด้วย Glob/Read ซึ่งไม่ใช่การเรียก skill จริง · office จึงส่ง `/<name> <args>` เป็น prompt และย้าย persona/context ของเทิร์นแรกไปไว้ใน `--append-system-prompt-file <ไฟล์ 0600 ใน .office/cache/prompts/>` (ไม่ใส่ prompt ใน argv) แล้วลบไฟล์เมื่อเทิร์นจบ · เทิร์นต่อ (resume) ส่ง `/<name> <args>` ตรง ๆ
  - **Codex 0.172.0** — `codex exec` ใส่รายชื่อ skill ใน `.agents/skills` ไว้ใน context แล้วเปิด `SKILL.md` เอง (`cat` ผ่าน shell — ทำได้ใน sandbox `read-only`) · mention `$<name>` ที่ไหนใน prompt ก็ได้ office จึงคง persona ไว้ข้างหน้าแล้วต่อด้วย `$<name> <args>`
  - ข้อความที่ขึ้นต้นด้วย `/` แต่ไม่ใช่ skill ของ engine นั้น ส่งเป็นข้อความธรรมดา (UI บอกไว้ใต้ช่องพิมพ์)
- ข้อจำกัด: อ่าน skill จาก workflow root เท่านั้น ถ้าแชตรันในโฟลเดอร์โปรเจกต์อื่นของ `.code-workspace` CLI จะหา skill จาก cwd ของมันเอง

*EN:* `GET /api/skills` (token required) lists `.claude/skills/*/SKILL.md` (claude) and `.agents/skills/*/SKILL.md` (codex) with a frontmatter description ≤ 160 chars; capped, symlink escapes ignored. Verified headless forms: **Claude Code** expands a slash command only when it is the first text of the prompt, so a skill turn sends `/<name> <args>` and the first turn's persona/context goes to `--append-system-prompt-file` (a 0600 file, removed after the turn; prompts never go in argv). **Codex** lists workspace skills in its context and reads the SKILL.md itself; a `$<name>` mention selects it, so the persona stays in front.

## ทำงานอย่างไร

| ส่วน | ที่มา |
|---|---|
| ใครทำอะไรอยู่ | Claude hooks (`hooks/claude-hook.mjs`), Codex notify (`hooks/codex-notify.mjs`) + rollout watcher, wrapper `bin/spawn.mjs` → `.office/events.jsonl` (redacted) |
| คำขอ / คำตอบ / worker ที่รัน / งบที่เหลือ | อ่านจาก bridge: `context/agent-bridge-ledger.jsonl`, `agent-bridge.lock*`, `agent-bridge-runs/` — office ไม่เขียนไฟล์ของ bridge |
| มอบหมายงาน (`aw ask`, ปุ่มสั่งงาน, `POST /api/request`) | สร้าง task packet ที่ถูกต้อง → `scripts/agent_bridge.py --execute` (ช่องทางเดียว นับงบ/lock/ledger ชุดเดียวกัน) |
| Living handoff | `.office/context/handoff.md` รูปแบบเดียวกับ `context/handoff.template.md` เติมจาก session-state, task log, git, ledger, notes |
| การใช้ limit | Claude stream-json `rate_limit_event` (ทุกเทิร์น spawn — ไม่ต้องติดตั้ง statusline), Claude status line (`rate_limits`), Codex rollout `token_count`, ข้อความใน log, หรือปุ่มตั้งเอง · ค่าใหม่สุดชนะไม่ว่ามาจากแหล่งไหน และค่าล่าสุดเก็บใน `.office/cache/limits.json` (อยู่รอดหลัง restart) · เกจแสดงทั้ง 5 ชม. และ 7 วัน (% + เวลารีเซ็ตตามเวลาเครื่อง) |

### สิทธิ์ของ agent ที่ office เปิด (ตาม `accessMode` ของ bridge)

| role | Claude (`--tools`/`--allowedTools`, `--permission-mode dontAsk`) | Codex sandbox |
|---|---|---|
| *(round 11: ใน `--allowedTools` ทุก Read/Edit/Write เป็นกฎ path ของโฟลเดอร์ที่อนุญาต · round 12: role ที่เขียนได้มี `--disallowedTools` ของ protected paths และ Codex `workspace-write` = permissions profile ที่ protected paths เป็น read — ดู "Protected paths")* | | |
| อั่งเปา (โหมด Work) | `Read,Glob,Grep,Edit,Write` + `Agent` + Bash **เฉพาะ** `Bash(aw ask:*)`, `Bash(node office/bin/ask.mjs:*)`, `Bash(node <root>/office/bin/ask.mjs:*)` และ (round 12) `Bash(aw persona:*)`, `Bash(node office/bin/persona.mjs:*)`, `Bash(node <root>/office/bin/persona.mjs:*)` — ใน session คำสั่งนี้สร้างได้แค่ proposal (`--tools` มี `Agent,Bash`, `--allowedTools` มีแค่กฎแคบ) | `workspace-write` |
| พายุ, ติ่มซำ, persona ใหม่ (dev/ux/hotdesk) | `Read,Glob,Grep,Edit,Write` | `workspace-write` |
| โบนัส | `Read,Glob,Grep,Edit,Write,WebSearch,WebFetch` (โหมด Plan: `Read,Glob,Grep,WebSearch`) | `workspace-write` |
| ใต้ฝุ่น (QA) และโหมด Plan | `Read,Glob,Grep` (Plan ใช้ `--permission-mode plan`) | `read-only` |

- *(ตารางนี้คือโหมด **Standard** — โหมด **Full access** ของ 1.7.0 ที่คนเปิดเองต่อแชต ดูหัวข้อถัดไป)*
- **Claude:** ไม่ให้ `Bash` ทั่วไปกับใครเลย และไม่ใช้ `bypassPermissions` (ในโหมด Standard) · อั่งเปาได้ Bash แค่ prefix ของ `aw ask` (ทดสอบจริงแล้ว: `a && b`, `a; b`, `$(…)` ถูกปฏิเสธทั้งหมดใน `dontAsk`) · ชนิดสิทธิ์มาจาก roster (`permissions: orchestrator|dev|qa|ux|research`) — มีแค่ orchestrator (อั่งเปา) ที่สั่งงานต่อได้ และโหมด Plan สั่งงานไม่ได้
- **Codex:** sandbox `workspace-write` **ยังรันคำสั่ง shell ได้** (Codex ไม่มีสวิตช์ปิด shell) แต่รันใน sandbox ของ Codex: เขียนได้เฉพาะใน workspace/cwd ยกเว้น protected paths, ไม่มี network และ `-a never` จึงไม่มีการขอสิทธิ์เพิ่ม · `read-only` รันคำสั่งอ่านได้แต่เขียนไม่ได้ · โหมด Standard ไม่ใช้ `danger-full-access` เลย
- โบนัสใช้ WebSearch/WebFetch ได้ = ข้อมูลออกนอกเครื่องได้ทาง URL ถ้ามี prompt injection ในไฟล์ของ workspace — อย่ามอบงานที่ต้องอ่านข้อมูลส่วนบุคคลให้โบนัส · โหมด Plan ไม่มี WebFetch
- cwd ของ spawn/bridge worker ต้องอยู่ใน workflow root หรือโฟลเดอร์ใน `.code-workspace` (ตรวจ symlink ด้วย)
- **Edit/Write จำกัด path (1.6, round 10):** ใน `--allowedTools` ทุก role ที่เขียนได้จะได้ `Edit(//<folder>/**)` และ `Write(//<folder>/**)` ต่อโฟลเดอร์ของ workspace (workflow root + โฟลเดอร์ใน `.code-workspace` เป็น realpath) แทน `Edit,Write` เปล่าๆ (`--tools` ยังมี `Edit,Write`) ทดสอบกับ Claude Code 2.1.333 + `dontAsk` แล้ว: เขียนและแก้ในโฟลเดอร์ได้ ส่วนเขียนนอกโฟลเดอร์ (ทั้ง absolute และ `../`) ถูกปฏิเสธ · path ที่มี `,` `(` `)` จะไม่ได้กฎ ทำให้เขียนในโฟลเดอร์นั้นไม่ได้ (ปิดไว้ก่อนเพื่อความปลอดภัย) · bridge worker ของ Claude (`scripts/agent_bridge.py`) ก็จำกัดแบบเดียวกันที่ `projectRoot` ของ packet
- **`aw ask` ใน session (round 10):** ถ้ามี `OFFICE_SESSION_ID` (เรียกจาก turn ของ office) `--project` และทุก `--source` ต้อง resolve (ตาม symlink) อยู่ในโฟลเดอร์ของ workspace ไม่อย่างนั้นได้ `bad_project` / `bad_source` · คนที่เรียก `aw ask` เองจาก terminal ไม่ถูกจำกัด
- *EN:* every write role's `--allowedTools` scopes `Edit`/`Write` to the workspace folders (`Edit(//<abs>/**)`, verified on 2.1.333 with `dontAsk`: inside allowed, outside denied); the bridge's Claude worker is scoped to the packet's `projectRoot`. Inside an office session (`OFFICE_SESSION_ID`) `aw ask --project/--source` must resolve inside the workspace folders.

## Full access และการส่งข้อความระหว่างทำงาน / Full access and steering (1.7.0)

### โหมดสิทธิ์ต่อแชต / Per-chat access mode

ในช่องพิมพ์ของทุกแชต (อั่งเปาและเพื่อนร่วมทีม) เลือกได้ว่า **Standard** (ค่าเริ่มต้น = ตารางด้านบน) หรือ **Full access** — เหมือนโหมด bypass permissions ของ Claude Code extension ใน VS Code

| | Claude | Codex |
|---|---|---|
| **Full access** | `--permission-mode bypassPermissions`, tool ครบชุด (ไม่มี `--tools` / `--allowedTools` / `--disallowedTools` / `--strict-mcp-config`), **input แบบ text ธรรมดา** (ไม่มี `--input-format stream-json` — มันตัด connector ของ claude.ai) · โหลด settings ทุกชั้น (user + project + local): CLAUDE.md, skills, MCP server (stdio/plugin), connector ของ claude.ai และ plugin ของผู้ใช้, hooks — "เหมือนใน VS Code" (ตรวจ init: ชุด tool เท่ากับ `claude -p --permission-mode bypassPermissions` ในโฟลเดอร์เดียวกัน) · นอก workflow root ใส่ office hooks เพิ่มด้วย `--settings` แมว/feed/usage จึงยังทำงาน · bridge worker ที่สืบทอด full ก็เหมือนกัน (ไม่ตัด MCP) | `exec --dangerously-bypass-approvals-and-sandbox` (หรือ `exec resume --dangerously-…`) ไม่มี sandbox ไม่มี approval ไม่ส่ง permissions profile ของ office · ยังส่ง `notify`, ตัด API-key env และเก็บ session เหมือนเดิม |
| **Standard** | เหมือน 1.6 (ตารางด้านบน) + **ไม่โหลดไฟล์ settings ใดเลย** (`--setting-sources ""`) · **ไม่มี MCP server** (`--strict-mcp-config` + `interconnect/no-mcp.json`) — งานที่ต้องพึ่ง MCP (เช่น MCP ของ game engine) ใช้ Full access | เหมือน 1.6 — และ **ส่งโหมดซ้ำทุก turn**: `exec resume` ที่ไม่ระบุสิทธิ์จะใช้สิทธิ์ที่เก็บไว้ใน thread เดิม (เช่น turn ที่เคย full) |
| **Plan** | `--permission-mode plan` เสมอ — **Plan ชนะ Full** | `exec --sandbox read-only resume …` (`-s` อยู่ระหว่าง `exec` กับ `resume` เพราะ `resume` ไม่มี `-s` ของตัวเอง) |

- เปลี่ยนโหมดมีผลตั้งแต่ **turn ถัดไป** · ป้าย **FULL ACCESS** (สีเหลือง/แดง) ขึ้นที่หัวแชตและบนแมวตลอดเวลาที่ turn นั้นรันแบบ full · ป้ายแสดง **นโยบายที่ส่งไปจริง** (`start.access`) ไม่ใช่แค่ค่าที่ตั้งไว้
- เปิด Full ครั้งแรกในแต่ละ session ของเบราว์เซอร์ต้องกดยืนยันคำเตือน (TH/EN) · API: `POST /api/chat/:id/access {access, confirm: true}` หรือแชตใหม่ `POST /api/chat {…, access: "full", confirmFull: true}`
- **Full = ไม่มีการอนุมัติเลย (unattended)** — คำตัดสินของเจ้าของ: "เลือก full แล้วไม่ต้องอนุมัติอะไร ไปนอนได้" · office เป็นแค่ภาพ (visualization) ของ session แบบ extension: ในแชต full **ไม่มีการ์ดใดๆ** — `aw persona add`, `aw workspace add/remove`, `aw handoff continue` ทำงานตรงเหมือนนอก office (ตรวจว่าอยู่ใน full turn จาก process ancestry เท่านั้น ไม่ใช่ env — `lib/fullturn.mjs`), ไม่มี access request, ไม่มีการ์ด protected file, ไม่มี git quarantine (ทั้งแชตและ bridge worker ที่สืบทอด full) · กดยืนยันครั้งเดียวตอนสลับเป็น full คือการคลิกเดียวของคน · ที่ยังอยู่ (ไม่ใช่ policy แต่เป็นความถูกต้องของภาพ): สลับเป็น full ได้โดยคนเท่านั้น, hooks ของ office ยังทำงาน, Stop/End หยุดทั้ง process tree, การแก้ bug ปิด session / handoff (ปิด session ไม่สร้าง session ต่อแม้ใน full: `aw handoff continue` ถูกปฏิเสธระหว่าง turn ของ `session-end`) · ไม่มี runaway guard แยก — งบของ bridge (`maxExecutionsPerTask`), timeout และเพดานแชตพร้อมกันยังใช้ตามเดิม
- **อนาคต (ยังไม่ทำ):** โหมดถามทีละ tool แบบ default ของ extension ทำได้ด้วย `--permission-prompt-tool` ของ Claude (office ตอบคำถามสิทธิ์ผ่าน UI) — ยังไม่สร้างใน 1.7.0
- **ลูกสืบทอดโหมดของแม่:** subagent ของ Claude (`Agent`) และ `spawn_agent` ของ Codex รันใน process ของแม่ จึงได้สิทธิ์เดียวกัน (Codex: ตรวจจาก source 0.172.0) · `aw ask` → bridge worker: `office/bin/ask.mjs` ค้นหา **full turn ที่กำลังรัน** ใน process ancestors ของตัวเอง (pid + เวลาเริ่ม ที่ server บันทึกไว้) แล้วออก grant ใช้ครั้งเดียว ผูกกับ sha256 ของ packet อายุ 10 นาที · `agent_bridge.py --full-grant` ยอมรับเฉพาะ grant ที่ตรง ไม่อ่าน `accessMode` ใน packet, env หรือ `OFFICE_*` เพื่อเรื่องนี้ · Windows (1.7.0): ไม่มี `ps` จึงอ่านตารางโปรเซสครั้งเดียวด้วย PowerShell ของระบบที่ path ตายตัว (`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`, `Get-CimInstance Win32_Process` — ไม่ใช้ PATH/SystemRoot ที่ agent ปลอมได้) ถ้าอ่านไม่ได้ → Standard (fail closed) · **ยังไม่ได้ทดสอบบน Windows จริง**
- **ไม่มี** ค่าเริ่มต้นระดับ office ให้เป็น Full (ตั้งได้แค่ต่อแชต โดยคน)

### ความเสี่ยงของ Full access (อ่านก่อนเปิด) / The honest risk

Full access = agent ทำได้ทุกอย่างที่บัญชีผู้ใช้ของคุณทำได้ **โดยไม่ถามก่อน**: รันคำสั่งใดก็ได้, แก้/ลบไฟล์ได้ทุกที่ (รวมโปรเจกต์อื่น, `~/.ssh`, `~/.aws`, ไฟล์ config ของ office เอง), ใช้ network ส่งข้อมูลออก, ใช้ MCP server และ credential ที่คุณมี, `git push --force`, ติดตั้งแพ็กเกจ · protected paths, proposal card, access request, git guard **ไม่ทำงาน** ในโหมดนี้ · prompt injection จากไฟล์ใน workspace, หน้าเว็บ, ผลของ MCP หรือ `.office/context/*.md` (ที่ agent ตัวอื่นเขียนได้) จะกลายเป็นคำสั่งที่รันได้จริง (1.7.0: แชต full ได้ handoff.md ในกรอบ `<<<HANDOFF … HANDOFF>>>` พร้อมคำเตือนว่าเป็นข้อมูลที่ไม่น่าเชื่อถือ ไม่ใช่คำสั่ง — ลดความเสี่ยงแต่ไม่ใช่ขอบเขตความปลอดภัย) · แชต full สามารถเปิด UI ของ office และสลับแชตอื่นเป็น full ได้ (มันมีสิทธิ์เท่าคุณอยู่แล้ว) · ใช้เฉพาะงานที่ไว้ใจ, workspace ที่มี backup/git, และอย่าใช้กับข้อมูลส่วนบุคคลที่ไม่จำเป็น (PDPA) ผู้เปิดเป็นผู้รับผิดชอบ

*EN:* Full access lets the agent do anything your OS account can, without asking: any command, any file anywhere, network egress, your MCP servers (stdio and plugin), your claude.ai connectors and credentials — a full Claude turn uses the plain text input exactly like `claude -p`, because `--input-format stream-json` loads no claude.ai connectors (verified on 2.1.333: the full turn's init tool set equals a plain `claude -p --permission-mode bypassPermissions` in the same folder, 123 tools / 41 MCP servers); so messages sent mid-turn to a full Claude chat are queued and run as the next turn (`--resume`) right after it, like Codex, and attachments (images too) go by path and are opened with Read (verified: a blue PNG → "blue"). Live mid-turn steering stays on standard Claude chats. Protected paths, proposals, access requests and the git guard are off — there are no approval cards at all (`aw persona` / `aw workspace` / `aw handoff continue` act directly, like outside the office), so a full chat can run unattended; the one-time confirm when you switch is the only click. The office only visualises it (hooks, cats, feed, usage, Stop/End). Standard turns, by contrast, load no settings file and no MCP server. Per-tool approval prompts like the extension's default mode (via Claude's `--permission-prompt-tool`) are a possible future addition. Prompt injection from any file, web page, MCP result or agent-written `.office/context` note becomes executable. A full chat can drive the office UI itself (it already has your rights). Use it only for trusted work on backed-up repos.

### Security invariant: คนเท่านั้นที่เปิด Full ได้

- ค่าจริงของโหมดอยู่ใน **state folder ของ server**: `~/.agents-workflow/office-state/<sha256(root)[:16]>/` (`access.json`, `queue.json`, `turns.json`, `grants/`, 0700/0600) — home จาก user database ไม่ใช่ `$HOME` · **ไม่อยู่ใน `.office/`** (chats.json ฯลฯ อยู่ใน workflow root ที่ agent แบบ write เขียนได้ และ server โหลด chats.json ตอนบูต จึงถือว่าไม่น่าเชื่อถือ)
- `~/.agents-workflow` เป็น protected path ของทุก write turn (Claude deny rule + Codex profile — 1.7.0: `none` คือ Codex แบบ Standard **อ่านไม่ได้ด้วย**, bridge ด้วย) · ถ้า state folder ไปอยู่ในโฟลเดอร์ที่ agent เขียนได้ (เช่นผู้ใช้อนุญาตโฟลเดอร์แม่) → ปิด Full ทั้งหมด (`state_unsafe`)
- record ของ Full **ผูกกับ** engine + role + cwd + engine session id ของแชต · ถ้ามีคนแก้ chats.json ให้แชต full ชี้ไป cwd/thread/role อื่น แชตนั้นกลับเป็น Standard
- เปลี่ยนโหมดได้ทาง API ที่ตรวจ token + Origin + Host เท่านั้น ไม่มีคำสั่ง `aw`, env, proposal หรือไฟล์ใดที่เปิด Full ได้ · token ไม่ถูกเขียนลงไฟล์ใดที่ agent อ่านได้ (1.7.1: เก็บแค่ `token.json` 0600 ในโฟลเดอร์ state ของ server ข้างบน) ไม่อยู่ใน env หรือ argv ของ agent และไม่อยู่ใน log (อยู่ใน `index.html` และ URL ที่ `aw office` พิมพ์บน terminal — อย่า redirect output ของ `aw office` ไปไฟล์ใน workspace)
- ขอบเขตจริงคือ **agent แบบ Standard เข้าถึง listener ไม่ได้** (ดู "Threat model ของ token"): Codex sandbox ไม่มี network (ตรวจจริงด้วย `curl` ใน smoke 1.7.0), Claude ไม่มี Bash ทั่วไป และ WebFetch (มีแค่โบนัส, GET อย่างเดียว) ถูกห้าม `localhost`/`127.0.0.1`/`[::1]`/`0.0.0.0` ด้วย deny rule

### หมายเหตุเกี่ยวกับ Full access input / Full access input note

- **Claude แบบ Full access:** `--input-format stream-json` ทำให้ CLI **ไม่โหลด connector ของ claude.ai เลย** · turn แบบ full จึงใช้ **input แบบ text ธรรมดา** (ไม่มี `--input-format`) → tool, MCP server (stdio/plugin) และ connector ของ claude.ai ครบเท่ารัน `claude -p --permission-mode bypassPermissions` ในโฟลเดอร์เดียวกัน
- **รูปใน Full access:** input แบบ text ส่ง image block ไม่ได้ → ทุกไฟล์แนบ (รวมรูป) ส่งเป็น path ใน prompt + `--add-dir <โฟลเดอร์>` แล้ว model เปิดด้วย Read tool

## Session และการสั่งงาน / Sessions and delegation (1.6, round 8)

**TH** — คุยกับอั่งเปาเป็นหลัก อั่งเปาเป็นคนปลุกทีม
- **Session** = แชต Console ของอั่งเปาหนึ่งห้อง (`.office/chats.json`, `kind: "session"`) · `POST /api/session` เปิด session ใหม่และ turn แรกเรียก skill `session-start` (Claude `/session-start`, Codex `$session-start`) · สถานะ: `active` (กำลังทำ หรือเงียบไม่ถึง 15 นาที) · `paused` (เงียบ, ปิดแท็บแล้วเรียก `/pause`, หรือ server เพิ่งเปิดใหม่) — กลับมาทำต่อได้ · `ended` (skill `session-end` จบด้วย exit 0) — อ่านอย่างเดียว ย้ายไปประวัติพร้อมรายชื่อทีม งานที่สั่ง และรายงานของแต่ละตัว · `session-end` ล้มเหลว → ยัง `active` พร้อม `lastError: "session_end_failed"`
- **จบ session ขณะทีมยังทำงาน** → server ตอบ 409 `teammates_running` ให้ UI ถาม: `wait` (รอให้เสร็จแล้วจบเอง) · `stop` (หยุดทั้งหมดแล้วจบ) · `detach` (จบ session แต่ปล่อยให้ทำต่อ แล้วเดินออกเองเมื่อเสร็จ) — พิมพ์ `/session-end` ใน Console ก็ผ่านการตรวจเดียวกัน
- **อั่งเปาสั่งงานในโหมด Work**: Claude ใช้ `Agent` โดยตั้ง `subagent_type` เป็น `name:` ใน frontmatter ของ `.claude/agents/*.md` หรือใช้ `aw ask` ผ่าน bridge · Codex ใช้ native `spawn_agent` และ `wait_agent` โดยตั้ง `task_name` เป็น role ID ใน roster และขึ้นต้น message ด้วยชื่องานบรรทัดเดียว (`Task: …` / `งาน: …`) ก่อน role brief — office ใช้บรรทัดนี้เป็นหัวข้องานของแมวลูก (ไม่มี → ใช้ prompt แรกของลูกเอง)
- **sessionId ไปกับทุกทาง**: Console ส่ง `--session <chatId>` ให้ `spawn.mjs` → env `OFFICE_SESSION_ID` (ลูกหลานทุกตัวสืบทอด) · hooks ใส่ `officeSessionId` ในทุก event · `aw ask` ใส่ `requestedBy.{sessionId, agentId}` ใน packet → bridge บันทึก `sessionId` ใน ledger และให้ worker เป็น `bridge-<runId>` (`OFFICE_BRIDGE_ROLE` = role ของ packet, parent = ผู้เรียก) จึงไม่ปนกับอั่งเปา · delegation ซ้อนชั้นได้ session ของพ่อแม่ (reducer เดินตาม `parentAgentId`)
- **งานที่อั่งเปาสั่ง**: `SubagentStart` ของ Claude ไม่มี prompt (ตรวจกับ 2.1.333 แล้ว) hook จึงเก็บ `description — prompt` (redacted ≤300 ตัว) ตอน `PreToolUse(Agent)` ไว้ใน `.office/cache/agent-briefs/` แล้ว `SubagentStart` มารับไปทีละอัน (rename = atomic)
- **หยุดงาน (Stop)**: แชต Console → kill process group · `spawn.mjs` → SIGTERM (ส่งต่อให้ CLI) · bridge worker → SIGINT ที่ bridge (ปิด worker ทั้ง group แล้วเขียน ledger `finished`) · **Stop ที่ session ของอั่งเปา (1.7.0) หยุดทุกอย่างที่ session นั้นเปิด** — turn ของตัวเอง + teammate ทุกตัวที่ถือ session id เดียวกัน (แชตที่ลิงก์, worker จาก `aw handoff continue`/`spawn.mjs`, bridge worker จาก `aw ask`) แม้ turn ของอั่งเปาจะจบไปแล้ว · **Windows**: ไม่มี process group/signal → `taskkill /T /F /PID` ทั้ง tree ทั้ง Stop, interrupt, timeout และ End (Codex บน POSIX ยังได้ SIGINT ครั้งเดียวก่อนตามเดิม) · **native subagent หยุดเดี่ยวจาก Office ไม่ได้** (ไม่มี handle) — หยุดแชตของอั่งเปาแทน
- **ปิดโดยไม่รันสกิล (force end, 1.7.0)**: session ที่ค้าง `session_end_failed` หรือค้างอยู่ → ปุ่ม "ปิดโดยไม่รันสกิล" (ยืนยันก่อน) · `POST /api/session/:id/end {force: true, confirm: true}` หยุดทีม + turn ที่รันอยู่ ตั้งเป็น `ended` (`forcedEnd: true`) แล้วอั่งเปาเดินออก ไม่รัน `session-end` ซ้ำ (ขั้น log/memory ที่ skill ยังไม่ได้ทำจะถูกข้าม)
- **ปิด session ไม่สร้าง session ต่อ (1.7.0, field report)**: turn ของ `session-end` ได้ env `OFFICE_SESSION_ENDING=1` (ลูกหลานสืบทอด) — `aw handoff` แค่เขียนไฟล์, `aw handoff continue`/`--to` ถูกปฏิเสธ (exit 3) ทั้ง Standard และ Full · SKILL ขั้น 6 บอกชัดว่าห้ามใช้ `--to`/`continue` · อั่งเปามี `Bash(aw handoff:*)` แล้ว (เดิมไม่มี → `aw handoff` ถูกปฏิเสธ → agent หันไปใช้ `node … --to claude`) · แชตที่ต่อจาก handoff ได้รู้สถานะของ session ก่อนหน้า: ถ้า **ENDED** ให้สรุปแล้วรอคำสั่ง ไม่ทำงานค้างหรือ dispatch เอง
- **ที่นั่ง**: server คำนวณใน `/api/state → seats` (`lib/seats.mjs`) ห้อง: head 1 (+โต๊ะประชุม 4) · dev 4 · qa 2 · design 2 · research 2 · ห้องนั่งเล่นแถวละ 8 (โซฟา 3, bean bag 2, เบาะ 3) เพิ่มแถวได้เรื่อยๆ ไม่มีแมวซ้อนที่เดียวกัน · ห้องเต็ม → ไปทำงานในห้องนั่งเล่นด้วย laptop (`pose: laptop`) · เสร็จแล้วงีบ (`nap`) 2 นาทีแล้วเดินออก · session paused → ทีมงีบในห้องนั่งเล่น อั่งเปาหลับที่โต๊ะ (`sleep-desk`) · resume → ทีมกลับโต๊ะ
- **ห้องตามงาน (round 10)**: แมวที่ **กำลังทำงาน** ย้ายไปห้องที่ตรงกับประเภทงาน (`research` → ห้องสมุด/research · `dev` · `design` · `qa`) แล้วนั่ง **ที่นั่งแขก** ของห้องนั้น (ห้องละ 2, `kind: "visitor"`) ก่อน ถ้าเต็มจะใช้โต๊ะว่าง ทั้งสองแบบใช้ `pose: laptop` ถ้าเต็มทั้งหมดจะไปห้องนั่งเล่นแบบ laptop (`reason: "overflow"`) แมวที่มีโต๊ะในห้องนั้นได้นั่งก่อนแขกเสมอ ไม่มีแมวซ้อนที่เดียวกัน
  - ประเภทงาน (`agents[].taskType`) มาจาก (1) brief ของ Claude `Agent` tool (`description — prompt` ที่เก็บตอน `PreToolUse(Agent)`) (2) bridge: `workMode: review` → qa ไม่อย่างนั้นใช้ `goal` (3) `spawn.mjs --task` · ตัวจัดประเภทใช้ keyword ไทย+อังกฤษ (`lib/tasktype.mjs`: research = research/investigate/compare/summarize/หาข้อมูล/ค้นคว้า/สรุป/เปรียบเทียบ · design = design/UI/UX/layout/sprite/colour/mockup/ออกแบบ/หน้าจอ/ดีไซน์ · qa = test/review/QA/verify/audit/ตรวจ/ทดสอบ/รีวิว · dev = implement/fix/bug/refactor/code/endpoint/migrate/เขียนโค้ด/แก้บั๊ก/พัฒนา) คำกริยาให้ 2 คะแนน คำนามให้ 1 ถ้าเสมอหรือไม่เจอเลยจะอยู่ห้องประจำ
  - **Live hint**: ถ้า tool 8 ครั้งล่าสุด (นับเมื่อมีอย่างน้อย 5 ครั้ง) เป็น WebSearch/WebFetch ≥ 60% → research (`taskSource: "live"`) · เปลี่ยนห้องได้ไม่เกิน 1 ครั้งต่อ 60 วินาที (การจัดห้องครั้งแรกไม่ต้องรอ) จึงไม่เดินกลับไปมา
  - ปิดทั้ง office: `office/config.json` `"roomByTask": false` · ปิดราย persona: frontmatter `office.roam: false` (ใช้กับ 5 ตัวหลักได้ด้วย) · แมวที่ไม่ได้ทำงานและอั่งเปาไม่ย้ายตามงาน
  - `seats[]` มี `reason` (`home` | `task` | `overflow`) และ `taskType` · `layout.visitors` = `{dev:2, qa:2, design:2, research:2}`, `layout.roomByTask`
  - session ที่สองนั่งฝั่งไกลของโต๊ะประชุม (`MEETING_ORDER` = 1, 2, 3, 0) ป้ายชื่อจึงไม่ทับอั่งเปาที่โต๊ะ head
- **Roster**: `persona/*.md`, `.claude/agents/*.md`, `.agents/agents/*.md` (ดู `persona/README.office.md`) → `/api/roster`, `state.roles` และการจับคู่ role ทั้งหมด (hooks, bridge, console) — persona ใหม่ใช้ได้ทันทีโดยไม่ต้องแก้โค้ด
- **ชื่อ session**: ตั้งจากข้อความจริงข้อความแรกของผู้ใช้ (redact, ≤60 ตัว) ไม่ใช้ `/session-start` หรือข้อความที่ server สร้าง ก่อนมีข้อความแรกจะแสดงเป็น `Session · YYYY-MM-DD HH:MM` เปลี่ยนชื่อได้ด้วย `PATCH /api/sessions/:id` (`titleSource`: `default` · `message` · `user`)
- **ขั้นสูง (Advanced)**: การสั่งงานตรง (`POST /api/request`) และการคุยตรงกับแมวที่ไม่ใช่อั่งเปา (`POST /api/chat` ที่ role อื่น) ยังใช้ได้เหมือนเดิม UI รอบ 9 ไม่ส่ง `sessionId` จึงไม่นับเป็นงานของ session ใด (API ยังรับ `sessionId` ได้เพื่อความเข้ากันได้)
- **Codex sandbox**: การเรียก CLI bridge จากใน sandbox ไม่รองรับ ลูก Codex ใช้ thread ID เต็มและสืบทอด Office session จาก parent thread ที่ลงทะเบียน

**EN** — you talk to Angpao; Angpao wakes the team.
- A **session** is one Angpao console chat. `POST /api/session` opens one; its first turn runs the `session-start` skill. States: `active` · `paused` (quiet 15 min, tab closed → `/pause`, or the server restarted; resumable) · `ended` (the `session-end` skill finished with exit 0; read-only history with the team, each task and report). A failed `session-end` stays `active` with `lastError: "session_end_failed"`.
- Ending while teammates still run → `409 teammates_running`; the UI asks `wait` | `stop` | `detach`. Typing `/session-end` in the console goes through the same check.
- Angpao delegates in work mode. Claude uses the `Agent` tool (`subagent_type` = the frontmatter `name:` in `.claude/agents/*.md`) or the `aw ask` bridge. Codex uses native `spawn_agent` and `wait_agent` with the roster role ID as `task_name`, and starts the message with a one-line task title (`Task: …` / `งาน: …`) before the role brief; the office shows that line as the child's topic (none → the child's own first prompt).
- The session id travels everywhere: `--session` → `OFFICE_SESSION_ID` (inherited by nested runs) → hook events (`officeSessionId`) → packet `requestedBy.sessionId` → ledger `sessionId` → bridge worker env (`bridge-<runId>`, its parent = the caller).
- Stop: console chat → process group · spawn → SIGTERM · bridge → SIGINT to the bridge (clean worker shutdown + ledger record) · Native subagents can be managed from their parent chat. Running headless agents cannot take new messages.
- 1.7.0: **Stop on a session stops everything it started** (its turn + every running teammate with its session id: linked chats, `aw handoff continue` / spawn workers, `aw ask` bridge workers), even after its own turn ended. On **Windows** every stop / interrupt / timeout / End is `taskkill /T /F /PID` on the tree (no process groups there); Codex keeps its one-SIGINT-first path on POSIX. **Force end** ("End without running the skill", with a confirm) closes a session stuck in `session_end_failed`: team and turn stopped, `ended` + `forcedEnd: true`, Angpao walks out, the skill is not re-run. **Ending never spawns a successor:** the session-end turn carries `OFFICE_SESSION_ENDING=1`, so `aw handoff continue` / `--to` is refused (standard and full); plain `aw handoff` only writes the file. A continuation chat is told the previous session's state (ENDED → summarise and wait).
- Angpao keeps one seat across Console turns and leaves when session-end succeeds. Seats come from the server (`state.seats`, `lib/seats.mjs`).
- **Task rooms (round 10):** a *working* teammate moves to the room of its task type (`agents[].taskType`: research | dev | design | qa, from the Agent-tool brief, the bridge `workMode`/goal, or `spawn --task`; TH+EN keywords in `lib/tasktype.mjs`, ties → home). It takes a visitor seat there (2 per room, `kind: "visitor"`), then a free desk, both with `pose: "laptop"`; otherwise the living room (`reason: "overflow"`). Owners are seated before visitors. A live hint (≥ 60% of the last 8 tool calls are WebSearch/WebFetch) means research; the type changes at most once per 60 s. Turn it off with `"roomByTask": false` in `office/config.json`, or per persona with `office.roam: false`. Seats carry `reason` (`home` | `task` | `overflow`) and `taskType`.
- Feed lines the server writes in the workspace language carry `feed[].code` (+ `exitCode`) and agents carry `activityCode`, so the UI can show them in the viewer's language (`exit`, `waiting`, `needs_input`, `session_end`, `subagent_start`, `subagent_done`, `codex_turn_start`, `codex_turn_complete`, `compact`, `stop_error`, `limit_log`, `thinking`, `starting`, `done`, `error`, `process_gone`). Codex shell activity uses labels such as `exec: git`, `exec: aw handoff`, or `exec: node check.mjs`.
- `GET /api/agent/:id` answers right after `POST /api/chat` (before the first event) with the chat's agent (`pending: true`) instead of 404.
- Session title: taken from the user's first real message (redacted, ≤ 60 characters), never from `/session-start`, a skill body, a pure acknowledgement ("ok", "ลุยต่อ") or a prompt the server made. Until then it is `Session · YYYY-MM-DD HH:MM`. Rename it with `PATCH /api/sessions/:id {title}`; `null` resets it.
- Advanced: a direct assignment (`POST /api/request`) and a direct chat with a cat other than Angpao still work. The round 9 UI sends no `sessionId`, so that work is not part of any session.
- `state.delegation = {claude: true, codex: true}`. The watcher links native Codex helpers to the parent Office session using full thread IDs.
- The CLI bridge is unsupported from inside the Codex sandbox.

## ออฟฟิศ S/M/L และงานศิลป์ / The office world and its art (1.8.0, r20)

ออฟฟิศมี 3 ขนาด (S/M/L) และขยายหรือย่อเองตามจำนวนแมว มีห้องหัวหน้าแยกห้องพร้อมเตียง ลานต้นไม้ที่ต้นไม้แกว่ง ห้อง dev ห้องดีไซน์ QA และห้องสมุด ห้องพักที่มีเตียงหลายเตียง และสวนกลางคืน แมวใช้เฟอร์นิเจอร์ตามงานที่ทำ เช่น นั่งพิมพ์ที่โต๊ะจอคู่ วาดที่ขาตั้งภาพ อ่านที่โต๊ะอ่านหนังสือ ทดสอบที่ bench QA นอนบนเตียง นั่งม้านั่ง ดื่มน้ำ และขึ้นคอนแมว ส่วนอั่งเปาจะงีบที่โต๊ะก่อน แล้วค่อยไปนอนบนเตียงในห้องตัวเอง ถ้าเปิด reduced motion ภาพทั้งหมดจะหยุดนิ่ง ถ้าอยากใช้แผนที่แบบเดิม ให้ตั้ง `world.engine: "classic"`

*EN:* Three world sizes, chosen from the cats in the office, drawn from one furniture atlas (`web/assets/sprites/world.png`, `manifest.json` `world`) by `web/worldart.js`. Layout data is `web/layouts/{s,m,l}.js` (generated by `tools/world/gen-layouts.mjs`). Art pipeline (dev only, never in the npm package): `tools/sprites/world/build_sheets.py` and `tools/sprites/cats/build_cats.py` rebuild the approved sheets from their `source/` folders (the large source atlases are git-ignored — how to restore / regenerate them: `tools/sprites/README.md`), then `python3 office/tools/sprites/import_packs.py` packs the atlas, copies the cat sheets and updates the manifest (`node office/tools/sprites/build.mjs` rebuilds only the fx sheet). Preview / QA: `?mock=1&scene=world&world=s|m|l`.

### High-rise world (1.9.0, in progress)

A second world style — the owner-approved two-level mezzanine high-rise (`tools/sprites/world/v19/`) — has its **atlas, layouts, validated walk routes, proof renders and a live browser renderer (structural blockout)** done. Pipeline: `tools/sprites/import_packs.py` also packs `web/assets/sprites/highrise.png` (`manifest.json` `highrise`); `tools/world/dump-highrise-approved.py` re-reads the exact approved seat anchors from the composer (`v19/review5/compose.py`, which draws `SEATS.png`) into `tools/world/highrise-approved.json` **together with the walkable-floor rectangles and the full blocker set** (furniture, statue/plinth, planters, stair base, elevator core, atrium back wall, railings, side-glass façade); `tools/world/gen-highrise.mjs` emits `web/layouts/highrise-{s,m,l}.js` (20 / 33 / 59 stations) and adds the furniture footprints to the blocker set.

`web/layouts/highrise-nav.js` builds the walk graph **on demand** by rasterising an 8-px floor grid from the walkable rects minus the (clearance-inflated) blockers, so cats loop around the statue, enter rooms from the atrium side, reach each seat via the aisle in front of its furniture (final `use` step only) and change level only through a stair/elevator edge. `test/r26-highrise-routes.test.mjs` (56 tests) is the release gate: every station reachable both ways, **every walked edge sampled every 2 px stays in the walkable area and off every blocker**, stair/elevator each independently serve the mezzanine, plus negative controls. Proof renders + ROUTES notes: `tools/sprites/world/v19/review7/` (`{S,M,L}-{day,night}.png`, `ROUTES-{S,M,L}.png`, `ROUTES.md`).

`web/highrise-live.js` (open `web/highrise.html?size=m&theme=day` — `?size=s|m|l`, `?theme=day|night`, `?seek=<ms>` for a deterministic frame) draws the live two-level scene in order (sky → clouds → skyline → building/floors/walls → under-cat pieces → cats y-sorted per level → over-cat railings → night room-light pools → UI), animates cats along the validated routes with the 14-step stair, the glass-elevator cab carrying a cat between levels, and the entrance-door FSM, reusing the `worldart-highrise.js` city / room-light / door FSMs. Verified headless in Chrome (`review7/LIVE-{S,M,L}-{day,night}.png`, `WALK-STAIR-SEQ.png`, `ELEVATOR-CAB-SEQ.png`). **Remaining:** skin the blockout with the `highrise.png` atlas sprites to match `review5/*.png`, and wire `O.HighriseLive` into `office.js`/`applyWorld` as the default S/M/L engine (today it is a standalone preview page).

## ตั้งค่า

- `office/config.json` — `mode` (`viewer` default | `console`), `externalIdleMinutes` (default 20), `bossSeats` (default 4, 1–6), `port`, `maxConcurrentChats` (default 3), `roomByTask` (default `true`: แมวที่ทำงานอยู่ย้ายไปห้องตามประเภทงาน · `false` = อยู่โต๊ะประจำ), `roles.<role>.defaultEngine` (`claude` | `codex` | `auto` = CLI ที่ไม่ใช่ผู้เรียก), `lang` (`th` | `en`), `font` (เขียนโดย `aw office --font`), `media` (ไม่ใส่ = ค่าเริ่มต้น: `maxUploadBytes` 10485760, `maxAttachments` 4, `retentionDays` 14, `maxServeBytes` 26214400, `urlTtlSeconds` 1800) · `aw upgrade` ไม่เขียนทับ (เพิ่มเฉพาะ `lang`)
- `interconnect/model-budget-policy.local.json` — ของ bridge เอง: `limits.maxConcurrentCliWorkflows` (office ตั้งเป็น 3 ตอนติดตั้ง), `maxExecutionsPerTask`, `maxPremiumExecutionsPerTask` · ลบไฟล์เพื่อกลับไปค่าเดิมของ 1.5.0
- hooks: `aw office --install` merge `office/claude-settings.office.json` เข้า `.claude/settings.json` (เก็บ permission/hook เดิม, รันซ้ำไม่เพิ่มซ้ำ, ไม่ทับ statusLine ที่คุณตั้งเอง) · ถอดด้วย `aw office --uninstall-hooks` · คำสั่ง hook ตรวจว่ามีไฟล์ด้วย `node -e` (ใช้ได้ทั้ง sh/bash/cmd/PowerShell) จึงไม่ทำอะไรเมื่อเปิด Claude ในโฟลเดอร์ที่ไม่มี office/ · `aw upgrade` แปลง hook แบบเก่า (`[ -f … ]`) ให้อัตโนมัติ
- **Windows — PowerShell และ `bash`:** ใน PowerShell คำสั่ง `bash …` อาจเปิด **WSL** แทน Git Bash (คนละ filesystem/Node/CLI) · office, bridge และ `aw` **ไม่เรียก `bash` เลย** (spawn ตรงโดยไม่ใช้ shell) · ให้ agent และคุณใช้ `node …`, `python …`, `aw …` ตรงๆ แทนการห่อด้วย `bash -c` · template ไม่ allow `Bash(bash:*)` / `Bash(sh:*)` แล้ว
- **Bridge timeout:** ค่าเริ่มต้น 1800 วินาที (30 นาที, 1.7.0 — เดิม 600) ปรับได้ที่ `limits.timeoutSeconds` ใน `interconnect/model-budget-policy.local.json` (`aw upgrade` ไม่เขียนทับ) · หมดเวลา → bridge หยุดทั้ง tree (POSIX process group / Windows `taskkill /T`)
- **Windows:** office ไม่ใช้ shell เลย จึงแปลง shim `claude.cmd` / `codex.cmd` ของ npm (หาด้วย `where`) เป็น entrypoint จริงก่อน (`codex.js` ผ่าน Node, `claude.exe` หรือ `cli.js`) แบบเดียวกับ `scripts/agent_bridge.py` · ถ้าหาไม่เจอจะแจ้ง error ชัดเจน (แนะนำ WSL) · ยังไม่ได้ทดสอบกับ CLI จริงบน Windows — CI รัน test บน Windows แต่ test ที่ใช้ fake CLI แบบ shebang ถูกข้าม · ปุ่ม Stop บน Windows (1.7.0) ใช้ `taskkill /T /F` ทั้ง tree แล้ว (เดิมหยุดแค่ spawn.mjs แล้ว CLI ลูกค้าง) — unit-tested ด้วย platform จำลอง ยังไม่ได้ลองบน Windows จริง
- **Codex notify:** Office-launched commands pass `-c notify=[…]`. For a standalone terminal session, trust the workspace and configure `notify = ["node", "<absolute path>/office/hooks/codex-notify.mjs"]` in `.codex/config.toml`. The hook queues turn completions for the Office server. The server merges rollouts and notifications into one Stop per thread and turn.

## PDPA / ข้อมูลในเครื่อง

ข้อมูลที่เขียนลงเครื่อง (ทั้งหมดอยู่ใน `.gitignore` — `aw init`, `aw upgrade`, `aw office --install`, `aw ask`, `aw handoff` และ server เพิ่มให้เอง; `aw doctor` ตรวจ):

| ที่ | มีอะไร | redacted? |
|---|---|---|
| `.office/events.jsonl`, `chats.json`, `context/handoff.md` | สรุปเหตุการณ์ ชื่อแชต handoff | ✓ redactor (อีเมล, LINE ID, เบอร์ไทย, เลขบัตรประชาชน 13 หลัก, เลขบัตร, token/key/Basic auth) + ตัด ≤140 ตัวอักษร · ไม่เก็บ tool input/output หรือเนื้อไฟล์ |
| ⚠️ `context/agent-bridge-packets/*.json` | **ข้อความงานดิบตามที่พิมพ์** (`aw ask --task`, ช่อง "สั่งงาน" ใน UI) — bridge ต้องใช้ส่งให้ worker | ✗ ดิบ |
| ⚠️ `context/agent-bridge-runs/` | stdout/stderr ดิบของ worker | ✗ ดิบ |
| ⚠️ `.office/logs/<agentId>.log` | output ดิบของ CLI (ไฟล์สิทธิ์ 0600, โฟลเดอร์ 0700) | ✗ ดิบ |
| ⚠️ `.office/uploads/` | รูปที่แนบใน Console (ชื่อสุ่ม, 0600/0700) — ลบอัตโนมัติเมื่อเก่ากว่า `media.retentionDays` | ✗ ดิบ (รูป) |
| ⚠️ `context/agent-bridge-packets/attachments/` | สำเนารูปที่แนบให้ bridge worker | ✗ ดิบ (รูป) |
| `office/config.json` → `extraFolders` | path ของโฟลเดอร์ที่อนุญาต (ไม่มีเนื้อไฟล์) — **โฟลเดอร์เหล่านั้นอาจมีข้อมูลส่วนบุคคล** | – |
| `context/agent-bridge-ledger.jsonl*`, `agent-bridge.lock*` | บัญชี dispatch / slot lock (ไม่มีข้อความงาน) | – |
| `.office/cache/agent-briefs/` | งานที่อั่งเปาสั่ง subagent ระหว่าง `PreToolUse(Agent)` กับ `SubagentStart` (ลบเมื่อถูกรับ หรือเมื่อเก่ากว่า 1 ชม., ไฟล์ 0600) | ✓ redactor, ≤300 ตัวอักษร |
| `.office/chats.json` → `team` | ทีมของ session ที่จบแล้ว (ประวัติ): role, งาน, รายงาน | ✓ redactor (สรุปจาก event) |

- ไฟล์ที่ติด ⚠️ เก็บไว้ debug **ในเครื่องเท่านั้น** ห้ามแชร์หรือ commit · workspace จาก 1.5.0 ที่เคย commit ไฟล์เหล่านี้ไปแล้ว `.gitignore` ไม่ถอดให้ — `aw upgrade` จะเตือนพร้อมคำสั่ง `git rm --cached`
- `dryRun` (ทั้ง `POST /api/request`, `POST /api/handoff` และ `aw ask --dry-run`) ไม่เขียนอะไรลง workspace
- ห้ามใส่ข้อมูลส่วนบุคคลใน task ของ `aw ask` หรือใน `notes.md` — packet บอก worker ไว้แล้วว่าห้ามใส่ข้อมูลส่วนบุคคลในไฟล์และรายงาน
- **หัวข้องานของแมวลูก (1.8.2) แสดงบนแผนที่ Monitor และ drawer**: `description` ของ Agent tool, `--task` ของ `spawn.mjs` / `aw ask`, และบรรทัด `Task:` ของ `spawn_agent` **ห้ามมีชื่อคน** (นักเรียน ผู้ปกครอง ครู พนักงาน) — redactor ลบอีเมล เบอร์โทร LINE ID และเลขบัตรได้ แต่**ตรวจชื่อคนไม่ได้** ใช้ ID ภายในหรือคำกลาง ๆ แทน (เช่น "ตรวจเกรดของนักเรียน #1042" ไม่ใช่ชื่อจริง) · *EN:* child topics are shown on the map, the Monitor and the drawer; the Agent `description`, `--task` and the `spawn_agent` `Task:` line must not contain people's names — the redactor cannot detect names; use internal IDs instead (PDPA)

### Threat model ของ token

- token สุ่มใหม่ทุกครั้งที่เปิด server ใช้กับ POST ทุกตัวและ GET ส่วนตัว (`/api/chats`, `/api/workspace`, `/api/skills`, chat stream)
- **token กันได้แค่หน้าเว็บอื่นในเบราว์เซอร์ (drive-by / CSRF)** ไม่ได้กัน process อื่นในเครื่อง: โหมด console `GET /` ฝัง token ไว้ใน `<meta>` ของหน้า (viewer ไม่ฝัง — r19) และ `/api/state`, `/api/events` อ่านได้โดยไม่ต้องมี token — โปรแกรมใดก็ตามที่รันในเครื่องเดียวกันและเข้าถึง `127.0.0.1` ได้ ถือว่าใช้ office ได้เต็มสิทธิ์ (เท่ากับ user ที่รัน `aw office`) · สงสัยว่ารั่ว → `aw office --rotate-token`
- viewer: transcript (`/api/transcript`, ส่วนที่ต้องมี token ของ `/api/events`) และ media ยังต้องมี token · `/api/state` สาธารณะมีแค่สรุปที่ redact แล้ว (ชื่อ session ≈28 ตัวอักษร, feed 3 บรรทัดล่าสุด) ไม่มี transcript
- สิ่งที่กันข้ามเว็บ: bind `127.0.0.1` เท่านั้น · ตรวจ `Host` (กัน DNS rebinding) · ตรวจ `Origin` · ไม่ส่ง CORS header เลย (หน้าเว็บอื่นอ่าน token/สถานะไม่ได้) · ไม่รับ token ผ่าน query ใน POST
- จึงไม่ควรเปิด office บนเครื่องที่มีผู้ใช้หลายคนที่ไม่ไว้ใจกัน
- server ไม่ยอมเริ่มถ้าไม่ได้ระบุ workspace และโฟลเดอร์แม่ไม่มีไฟล์ `.code-workspace` (กันการเขียน `.office/` ลงใน template ของ package)


## HTTP (local UI plumbing)

| method | path | token | หมายเหตุ |
|---|---|---|---|
| GET | `/api/state` | – | `roles` (roster: built-in 5 + persona files; `kind`, `room`, `sprite`, `accessory`, `permissions.{work,plan}`), `rosterWarnings`, `agents` (+ `sessionId`, `parentAgentId`, `via`, `report`, `doneAt`, `feed` (3 ล่าสุด), `filesCount`, `mediaCount`, `stop`), `sessions`, `seats`, `layout`, `skills.{sessionStart,sessionEnd}`, `limits`, `handoff`, `timeline`, `requests` (แต่ละตัวมี `media: [{path, bytes, ext}]`), `bridge.{workers,budget}`, `chats`, `ui.{lang,font}`, `media.{maxUploadBytes,maxAttachments,types: ["*"],imageTypes}`, `folders.{extra: [{display, mode, ok}], count, list: [{name, display, inVSCode, access, builtin, ok}]}` (round 14), `access.pending` |
| GET | `/fonts/custom.<ext>` | – | ฟอนต์ที่ตั้งด้วย `aw office --font` เท่านั้น (อื่นๆ 404) |
| GET | `/api/events` | – | SSE: `state` (≤1/วินาที), `evt` |
| POST | `/api/request` | ✓ | `{toRole, toEngine?, task, mode?, own?[], attachments?[uploadId], dryRun?}` → ตรวจ login → bridge (economy) · `dryRun` = ตรวจอย่างเดียว ไม่เขียน packet |
| POST | `/api/handoff` | ✓ | `{to, role?, dryRun?}` → เปิด console chat ของ role นั้นบนอีก engine · body > 64 KB ได้ 413 |
| POST | `/api/limit` | ✓ | `{engine, level}` ตั้ง limit เอง |
| POST | `/api/chat` | ✓ | `{role, engine, message, attachments?[uploadId], chatId?/sessionKey?, cwd?, mode: work\|plan, sessionId?, endPolicy?, access?: standard\|full + confirmFull (แชตใหม่), interrupt?}` → `{chatId, sessionKey, agentId, sessionId, kind, access}` · แชตที่กำลังรัน → `{queued: true, message: {id, state, …}, delivery: live\|next_turn\|after_interrupt}` (1.7.0, แทน 409) · ข้อความว่างได้ถ้ามีรูป · `sessionId` = ผูกแชต Advanced กับ session · `/session-end` ใน session → ผ่านการตรวจทีมแบบ `/api/session/:id/end` |
| GET | `/api/chat/:id/stream` | ✓ (`?token=`) | SSE: `start` (พร้อมชุดสิทธิ์, `attachments` = จำนวนไฟล์), `media` (ไฟล์ที่ไม่ใช่รูป: `file: true, name, ext, mime`), `delta`, `tool`, `access_request`, `access_resolved`, `file`, `error`, `done` · 1.7.0: `start.access` = นโยบายที่ส่งจริง (`full`\|`standard`), `start.fromQueue`, `queue` `{id, state, text, interrupt, attachments, at}`, `access_mode` `{access, applies}`, `done.access` / `done.interrupted`, `error.code = queue_blocked` |
| POST | `/api/uploads` | ✓ | body = byte ดิบของ **ไฟล์ทุกชนิด**, `X-File-Name` (URI-encoded; ให้นามสกุลของไฟล์ที่ไม่ใช่รูป) → `{id, kind: image\|file, ext, url, name, mime, bytes, w?, h?}` · url ของไฟล์ = `/download/upload/:id` · 413 |
| GET · PATCH | `/api/folders` | ✓ | → `{workspace[], extra: [{path, display, mode, ok, error?}], max, enforcement.{claude,codex}}` + round 14 `folders: [{name, path, display, inVSCode, access: read\|write, builtin, removable, source: workspace\|extra, ok, error?, errorTh?}]`, `workspaceFile: {name, display, ok}\|null`, `workspaceError` · PATCH `{path\|ชื่อ, mode: read\|write\|null}` (null = เอาออกจากทั้ง `.code-workspace` และสิทธิ์; ใช้กับโฟลเดอร์ใน VS Code ได้ด้วย) · 400 `code`: `forbidden_root\|forbidden_home\|forbidden_hidden\|forbidden_system\|not_found\|not_dir\|inside_workspace\|bad_mode\|bad_path\|too_many\|not_listed\|workflow_root` + `error_th` |
| POST | `/api/folders` | ✓ | round 14 `{path: "~/…"\|"/abs", name?, mode?: read\|write (read), vscode?: bool (true)}` → `{added: {path, display, name, inVSCode, access}, …GET}` · 400 + `exposes_workspace_file\|contains_workflow\|already_listed\|bad_name\|no_workspace_file\|workspace_unreadable\|folders_not_array\|unsafe_file` · 409 `stale` |
| DELETE | `/api/folders` | ✓ | round 14 `{path\|ชื่อ}` หรือ `?path=` → `{removed: {path, display, name, from: ["workspace"\|"extra"]}, …GET}` · 404 `not_listed` · 400 `workflow_root\|ambiguous` |
| POST | `/api/folders/check` | ✓ | round 14 `{path}` → `{check: {input, path, display, exists, isDir, ok, suggestedName, git: {repo, branch, refused?}\|null, listed, error: {code, message, th}\|null}}` — ตรวจอย่างเดียว ไม่เขียน |
| POST | `/api/access/:id` | ✓ | `{decision: read\|write\|deny}` → `{id, decision, folder, folders}` + SSE `access_resolved` · 404 `unknown_request` (คำขออยู่ในหน่วยความจำต่อการรัน server) |
| POST | `/api/files/save` | ✓ | `{path, folder}` → `{savedTo: {path, display}}` · `folder` ต้องเป็นโฟลเดอร์ `write` ใน `extraFolders` (`bad_folder`) |
| GET | `/download/file?ref=` · `/download/upload/:id` | signed URL หรือ header | ไฟล์ทุกชนิด, `attachment` + `octet-stream`, ในโฟลเดอร์ที่อ่านได้เท่านั้น |
| DELETE | `/api/uploads/:id` | ✓ | `{deleted: true\|false}` |
| POST | `/api/media/sign` | ✓ | `{items: [{path} \| {uploadId} \| {file: "/abs"}]}` → `{items: [{path\|uploadId\|file, url, bytes?} \| {…, error}]}` (`file` = URL ดาวน์โหลดใหม่) |
| GET | `/media/upload/:id` · `/media/file?path=` | signed URL หรือ header | รูปเท่านั้น, ใน workspace เท่านั้น |
| POST | `/api/chat/:id/stop` | ✓ | kill ทั้ง process group (hard stop — คิวไม่ส่งต่อ) |
| POST | `/api/chat/:id/access` | ✓ | 1.7.0 `{access: standard\|full, confirm: true}` → `{access, applies: now\|next_turn}` · `confirm_required` / `state_unsafe` |
| POST | `/api/chat/:id/interrupt` | ✓ | 1.7.0 `{message?, attachments?}` — หยุด turn ปัจจุบัน (Claude: control interrupt · Codex: SIGINT ครั้งเดียว) แล้วส่งข้อความ |
| POST | `/api/chat/:id/queue/:msg/cancel` · `/api/chat/:id/queue/send` | ✓ | 1.7.0 ยกเลิกข้อความที่ยังไม่ส่ง (`not_cancellable`) · "ส่งเลย" `{messageId?}` (ข้อความ `uncertain` = ส่งซ้ำตามที่คนเลือก) |
| GET | `/api/chats` · `/api/workspace` | ✓ | รายการแชต (ชื่อ redacted; 1.7.0: `access`, `turnAccess`, `queue` = ข้อความที่ยังเปิดอยู่) · โฟลเดอร์ใน `.code-workspace` |
| GET | `/api/skills` | ✓ | skill ของ workspace: name, description, engines, userInvocable (อ่านอย่างเดียว) |
| GET | `/api/roster` | – | `{roles: Role[], warnings}` — รูปแบบ `lib/roster.mjs` ตรงๆ (`permissions` = ชนิดสิทธิ์) |
| POST | `/api/session` | ✓ | `{engine, cwd?, mode?}` → session ใหม่ของอั่งเปา; turn แรก = `session-start` → `{chatId, sessionId, agentId, skill}` |
| POST | `/api/session/:id/pause` · `/resume` | ✓ | → `{state}` · session ที่จบแล้ว 409 |
| POST | `/api/session/:id/end` | ✓ | `{policy?: wait\|stop\|detach, cancel?}` → `{started}` / `{deferred}` / `{cancelled}` · ทีมยังทำงานและไม่มี policy → 409 `{code: "teammates_running", running[], policies}` |
| GET | `/api/sessions` | ✓ | ทุก session (ใหม่ก่อน) + `team` (ชื่อ, งาน, รายงาน): session ที่จบแล้วใช้ snapshot ตอนจบ ส่วน session อื่นคำนวณสด |
| PATCH | `/api/sessions/:id` | ✓ | `{title: string}` เปลี่ยนชื่อ (redact, ≤60 ตัว, `titleSource: "user"` ไม่ถูกข้อความถัดไปทับ) · `{title: null}` กลับไปใช้ชื่ออัตโนมัติ → `{sessionId, title, titleSource}` |
| GET | `/api/agent/:agentId` | ✓ | drawer: `task`, `feed` (≤30), `files` (≤50), `media` (signed URL), `report`, `parent`, `session`, `stop`, `chatId`, `resumable`, `resumeReason` (`running\|subagent\|bridge\|session\|session_ended\|no_chat\|no_session_key`, null เมื่อ resume ได้), `injectable: false` |
| POST | `/api/agent/:agentId/stop` | ✓ | → `{stopped, how?: chat\|process\|bridge, reason?: subagent\|not_running\|no_process}` |

## Verified facts (Claude Code 2.1.333, codex-cli 0.172.0 — จาก `--help` และการรันจริง 2026-12-01)

- Claude: `-p` อ่าน prompt จาก stdin, `--output-format stream-json` ต้องคู่ `--verbose`, `--session-id <uuid>` / `--resume <id>`, `--tools`, `--allowedTools`, `--permission-mode` (`acceptEdits|auto|bypassPermissions|manual|dontAsk|plan`), `--strict-mcp-config --mcp-config` · hooks ทำงานใน `claude -p` ด้วย
- Codex: `-a never` ต้องอยู่ก่อน `exec` · `exec --json --sandbox … -C … -` · **`exec resume` ไม่มี `--sandbox` และ `-C` ของตัวเอง**: read-only ใส่ `--sandbox read-only` ระหว่าง `exec` กับ `resume` (1.7.0) และใช้ cwd ของ process · resume ที่ไม่ระบุสิทธิ์ใช้สิทธิ์เดิมของ thread · `--dangerously-bypass-approvals-and-sandbox` ใช้ได้หลัง `exec` และหลัง `exec resume` · `codex login status` ตอบทาง stderr · ไม่อ่าน project `.codex/config.toml` ถ้ายังไม่ trust
- รูป: `codex exec -i/--image <FILE>...` (variadic) และ `exec resume -i/--image <FILE>` · Claude `-p --input-format stream-json` รับ user message ที่มี `image` block base64 — ทดสอบจริงแล้วทั้งสองฝั่ง (PNG สีแดง 64×64 → Claude "สีแดง", Codex "สีแดงสด")
- ผู้เรียก `aw ask`: Claude Code ตั้ง `CLAUDECODE=1` ใน Bash tool; shell ของ Codex มี `CODEX_THREAD_ID`, `CODEX_SANDBOX` (ตรวจจริงทั้งสองฝั่ง) — ใช้เลือก engine ฝั่งตรงข้ามเมื่อไม่ระบุ `@engine`
- **การสั่งงาน (รันจริง 2026-12-01)**: tool ชื่อ `Agent` (input `{description, prompt, subagent_type}`) ต้องอยู่ทั้งใน `--tools` และ `--allowedTools` · `subagent_type` = `name:` ใน frontmatter ของ `.claude/agents/*.md` (ใช้ชื่อไฟล์ `dev-lead` → "Agent type 'dev-lead' not found") · `Bash(<prefix>:*)` กับ `dontAsk` อนุญาตเฉพาะคำสั่งที่ขึ้นต้นด้วย prefix (`&&`, `;`, `$( )` ถูกปฏิเสธ) · payload `SubagentStart` = `{session_id (ของแม่), prompt_id, agent_id, agent_type}` ไม่มี prompt/description · hooks ของ `.claude/settings.json` ทำงานใน `claude -p` ที่ Console เปิด และใน bridge worker (cwd = workspace) · smoke test จาก Console API: อั่งเปาส่งงานผ่าน Agent tool และ `node office/bin/ask.mjs` → office เห็นพายุ 2 ตัว (`via: subagent` และ `via: bridge`) ที่มี `sessionId` และ `parentAgentId` ของอั่งเปา
- rate limits: Claude stream-json `{type:"rate_limit_event", rate_limit_info:{status, resetsAt, rateLimitType, unifiedWindows:{five_hour|seven_day:{utilization 0..1, resetsAt epoch s, status}}, overageStatus, isUsingOverage}}` (Claude Code 2.1.333, ทุกเทิร์น; level: `status` ไม่ใช่ `allowed`/`allowed_warning` = hit, `allowed_warning` หรือหน้าต่างใด ≥ 80% = warn · bridge worker ใช้ `--output-format json` จึงไม่มี event นี้); Claude status line `rate_limits.five_hour|seven_day.{used_percentage,resets_at}` (เฉพาะ subscriber); Codex rollout `event_msg.token_count.rate_limits.{primary,secondary}`

## ทดสอบ

```bash
cd office && node --test        # node:test, ข้อมูลสังเคราะห์, ใช้ fake claude/codex บน PATH — ไม่เรียกโมเดลจริง
```
