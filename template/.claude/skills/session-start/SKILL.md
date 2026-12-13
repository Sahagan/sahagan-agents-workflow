---
name: session-start
description: เริ่ม session ร่วม Claude และ Codex โหลดกฎทีม memory และงานค้าง
user-invocable: true
---

# Session Start

1. ยืนยันบทบาทและ workflow root จาก `AGENTS.md` หรือ `CLAUDE.md` ที่ใช้จริง ยืนยัน project root แล้วอ่านขั้นเริ่มใช้งานใน `WORKFLOW.md` และ `interconnect/coordination.md` ก่อน route งาน ถ้ากลับจาก compaction, resume หรือบริบทไม่ชัด ให้ทำเฉพาะขั้นกู้บริบทใน WORKFLOW.md แล้วทำงานต่อใน session เดิม
2. แนะนำอั่งเปาและทีมตามภาษาใช้งาน สแกน `persona/` ทุกครั้งเพื่อพบ role ใหม่ ไม่ยึดรายชื่อใน memory อย่างเดียว
3. อ่าน PROJECT.md, memories/MEMORY.md และ memory ที่เกี่ยวข้อง; หากไม่มีให้บอกว่ายังไม่มี
4. รัน `python3 scripts/task_log.py brief --open` ที่ workflow root หรือใช้ absolute path ของ script (หนึ่งบรรทัดต่องาน: id · priority · status · title · ผู้ทำล่าสุด · idle · blk · ?owner) เทียบ `pending`, `in_progress` และ `blocked` กับ `context/session-state.json` และไฟล์จริง อ่านแถวเต็มด้วย `python3 scripts/task_log.py latest --open` เฉพาะงานที่จะทำใน session นี้ และใช้ `brief --all` หรือ `latest` เมื่อจำเป็นต้องดูงานที่ปิดไปแล้ว ถ้ารัน helper ไม่ได้ให้อ่าน log โดยตรงตามลำดับบรรทัดและระบุข้อจำกัด สรุปงานค้างแยกจาก follow-up เก่า งานเปิดที่ไม่มี `createdBy` (log ก่อน v2) ให้เติมตาม [Task-log](../../../WORKFLOW.md#task-log) เมื่อบันทึกครั้งถัดไป รัน `python3 scripts/task_log.py batch list` ด้วย: batch ที่ active หรือ paused ของ session นี้ให้ทำต่อจากคิว (`batch status` → `batch next`); batch ของ session อื่นที่เจ้าของสั่งให้ทำต่อ (สลับค่ายเพราะโทเคนหมด) ใช้ `batch adopt --batch <id>` ไม่ adopt เอง
5. รัน `python3 scripts/task_log.py ingest-codex` (บันทึก `assign`/`agent_result` ของ Codex `spawn_agent` ที่ขึ้นต้นด้วย `Task: [<taskId>]` จาก rollout ล่าสุด; รันซ้ำได้ ไม่เขียนซ้ำ) แล้วรัน `python3 scripts/task_log.py audit` รายงานจำนวน findings แยกตามชนิด งานเปิดที่ขาด `priority` หรือ `createdBy` ให้เติมด้วย `append` เมื่อรู้ค่า หรือถามเจ้าของหนึ่งคำถามต่องาน และแจ้ง `owner_question` ที่ยังรอคำตอบ จากนั้นใช้ขั้น[รับงานจากเจ้าของ](../../../WORKFLOW.md#รับงานจากเจ้าของ) กับทุกคำขอใหม่ของ session นี้
6. ถ้ามีโฟลเดอร์ `office/` และไฟล์ `.office/context/handoff.md` หรือ `.office/context/notes.md` ให้อ่านทั้งสองไฟล์ตามหัวข้อ Virtual Office ใน WORKFLOW.md แล้วเทียบกับไฟล์จริง ถ้าไม่มีให้ข้ามข้อนี้
7. ตรวจว่า project root ที่จะทำงานมีค่า model และ effort ตาม templates/project-runtime/ หรือยัง ถ้ายังให้รายงานว่าเป็นข้อตกลง ไม่ใช่ค่าที่ runtime บังคับ ไม่แก้ config ของผู้ใช้เอง
8. รายงาน project name, tech stack ที่ระบุจริง, phase, งานค้าง, memory และ routing ที่โหลดแล้ว และความสามารถ runtime ที่ขาดถ้ากระทบงาน
9. ถ้าไม่มี filesystem ให้ใช้ไฟล์แนบหรือ handoff ที่ได้รับจริง ระบุสิ่งที่ยังไม่ได้รับ ไม่อ้างว่าบันทึกหรือโหลดไฟล์ local แล้ว

เริ่มอัตโนมัติเฉพาะ session ของ orchestrator; worker ที่ได้รับ task packet ให้ทำงานนั้น ไม่เริ่ม protocol ซ้ำและไม่ spawn ตัวเอง

วิธีเรียก agent และ model อยู่ที่ interconnect/runtime-adapters.md อย่าเพิ่มกฎคู่ขนานใน skill นี้

ไฟล์ทักษะนี้ใน `.agents/skills/` และ `.claude/skills/` ต้องตรงกัน แก้คู่เมื่อเปลี่ยน wrapper ส่วนกฎหลักแก้ที่ WORKFLOW.md

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
