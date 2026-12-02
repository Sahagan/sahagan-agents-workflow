# อั่งเปา — Claude Code entrypoint

ผู้ควบคุมงานอ่าน [WORKFLOW.md](WORKFLOW.md) ครั้งเดียวต่อ session แล้วโหลด coordination, persona และกฎเฉพาะโครงการที่เกี่ยวข้อง ผู้รับ task packet ที่เป็น leaf อ่าน [worker contract](interconnect/worker-contract.md) และบริบทบทบาทหรือกฎเฉพาะงานใน packet ไม่โหลดชุดเริ่ม session ซ้ำ วิธีเรียกเครื่องมืออยู่ที่ [runtime adapters](interconnect/runtime-adapters.md)

กฎกลางชุดนี้ใช้ร่วมกับ Codex ผ่าน `AGENTS.md` ไฟล์เดียวกัน ไม่คัดลอกกฎกลับมาซ้ำใน entrypoint นี้ ถ้าต้องแก้กติกา ให้แก้ที่ WORKFLOW.md หรือ `interconnect/`

- ยึดคำสั่งระบบและนักพัฒนาของ runtime รวมถึงคำอนุญาตปัจจุบันของผู้ใช้ ก่อนค่าปริยายใน template
- Orchestrator เริ่ม session ด้วย protocol ใน WORKFLOW.md; subagent ที่ได้รับ task packet ให้ทำงานที่มอบหมาย ไม่เปิด session ใหม่และไม่มอบหมายงานตัวเองซ้ำ
- Role กับ model แยกกัน ใช้ [นโยบายโมเดลและงบ](interconnect/model-budget-policy.md) ไม่ inherit โมเดลแพงจากตัวหลัก ลูกเป็น leaf และเปิดพร้อมกันไม่เกินเพดานใน policy (ค่าเริ่มต้นครั้งละหนึ่งตัว)
- Skill อยู่ใน catalog ของ runtime หรือ `.claude/skills/` ต้องอ่าน SKILL.md ก่อนใช้ และตรวจว่าไฟล์มีจริง
- ถ้า root นี้ไม่ใช่ project cwd ให้รับ workflow และ project absolute paths จาก task packet ห้ามเดาว่า persona อยู่ใน repo ที่กำลังเปิดอยู่
- ส่งงานข้ามไป Codex ด้วย `scripts/agent_bridge.py` ตาม runtime adapters ผู้รับเป็น leaf คืนผลแล้วจบ ไม่เรียกกลับ

## วิธี Spawn Sub-Agents

- **Agent tool** (`subagent_type` = ค่า `name:` ใน frontmatter ของ `.claude/agents/*.md` ตรงตัว: `"พายุ Dev Lead"` · `"ใต้ฝุ่น QA Lead"` · `"ติ่มซำ UX/UI Designer"` · `"โบนัส Researcher"` — ชื่อไฟล์อย่าง `dev-lead` ใช้ไม่ได้) — แสดงใน Virtual Office อัตโนมัติ
- **persona CLI** (`claude -p` / `codex exec`) — ครอบด้วย wrapper เสมอ แม้ cwd อยู่ใน repo อื่น เพื่อให้ office เห็นแมวและ transcript ของมัน:

```bash
node <workflow>/office/bin/spawn.mjs --workspace <workflow> --role phayu --engine claude --task "<สรุปงาน>" \
  --cwd <project repo> -- claude -p "$(cat <workflow>/persona/dev-lead.md) <งาน>"
node <workflow>/office/bin/spawn.mjs --workspace <workflow> --role bonus --engine codex --task "<สรุปงาน>" \
  -- codex exec --json "<งาน>"
```

wrapper หา session ที่เรียกเองจาก `CLAUDE_CODE_SESSION_ID` (หรือใส่ `--parent-session <id>`) ปิด stdin ให้ ใช้กับ `run_in_background` ได้ รายละเอียดใน [WORKFLOW.md](WORKFLOW.md) หัวข้อ Virtual Office และ `office/README.md`
