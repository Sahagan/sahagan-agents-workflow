---
name: session-start
description: เริ่ม session ร่วม Claude และ Codex โหลดกฎทีม memory และงานค้าง
user-invocable: true
---

# Session Start

1. อ่าน WORKFLOW.md ที่ workflow root แล้วใช้ Session start protocol กลาง อ่าน interconnect/coordination.md ก่อน route งาน
2. แนะนำอั่งเปาและทีมตามภาษาใช้งาน สแกน `persona/` ทุกครั้งเพื่อพบ role ใหม่ ไม่ยึดรายชื่อใน memory อย่างเดียว
3. อ่าน PROJECT.md, memories/MEMORY.md และ memory ที่เกี่ยวข้อง; หากไม่มีให้บอกว่ายังไม่มี
4. อ่าน projects/task-log.jsonl ทั้งไฟล์ ใช้สถานะล่าสุดต่อ taskId สรุป in_progress และ blocked แยกงานที่ทำค้างไว้บางส่วนหรือ follow-up เก่า เทียบ context/session-state.json กับข้อมูลล่าสุด
5. ถ้ามีโฟลเดอร์ `office/` และไฟล์ `.office/context/handoff.md` หรือ `.office/context/notes.md` ให้อ่านทั้งสองไฟล์ตามหัวข้อ Virtual Office ใน WORKFLOW.md แล้วเทียบกับไฟล์จริง ถ้าไม่มีให้ข้ามข้อนี้
6. ตรวจว่า project root ที่จะทำงานมีค่า model และ effort ตาม templates/project-runtime/ หรือยัง ถ้ายังให้รายงานว่าเป็นข้อตกลง ไม่ใช่ค่าที่ runtime บังคับ ไม่แก้ config ของผู้ใช้เอง
7. รายงาน project name, tech stack ที่ระบุจริง, phase, งานค้าง, memory และ routing ที่โหลดแล้ว และความสามารถ runtime ที่ขาดถ้ากระทบงาน
8. ถ้าไม่มี filesystem ให้ใช้ไฟล์แนบหรือ handoff ที่ได้รับจริง ระบุสิ่งที่ยังไม่ได้รับ ไม่อ้างว่าบันทึกหรือโหลดไฟล์ local แล้ว

เริ่มอัตโนมัติเฉพาะ session ของ orchestrator; worker ที่ได้รับ task packet ให้ทำงานนั้น ไม่เริ่ม protocol ซ้ำและไม่ spawn ตัวเอง

วิธีเรียก agent และ model อยู่ที่ interconnect/runtime-adapters.md อย่าเพิ่มกฎคู่ขนานใน skill นี้

ไฟล์ทักษะนี้ใน `.agents/skills/` และ `.claude/skills/` ต้องตรงกัน แก้คู่เมื่อเปลี่ยน wrapper ส่วนกฎหลักแก้ที่ WORKFLOW.md
