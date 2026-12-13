---
name: session-end
description: ปิด session ร่วม Claude และ Codex บันทึก log memory และ handoff ตามหลักฐานจริง
user-invocable: true
---

# Session End

1. ยืนยันบทบาทอั่งเปาและ root ทั้งสองจาก entrypoint หากกลับจาก compaction, resume หรือบริบทไม่ชัด ให้ทำขั้นกู้บริบทใน WORKFLOW.md ก่อนบันทึก รัน `python3 scripts/task_log.py touched --since-session-start` (งานที่มีแถวใด ๆ ใน session นี้ พร้อมสิ่งที่เปลี่ยน) แล้วเทียบกับ `context/session-state.json` และหลักฐาน อ่านแถวเต็มด้วย `latest` เฉพาะงานที่ต้องบันทึก ไม่ใช้ `latest` ทั้งไฟล์ (ถ้าคำสั่งแจ้งว่าไม่มี marker ของ session ให้ใส่ `--since <เวลาเริ่ม ISO-8601>` ที่ยืนยันได้ ถ้ายังไม่ได้จึงตกไปใช้ `latest` และบอกในสรุป)
2. รัน `python3 scripts/task_log.py ingest-codex` แล้ว `python3 scripts/task_log.py audit` **ห้ามปิด session เงียบ ๆ** เมื่อยังมีงานเปิดที่ขาด `priority` หรือ `createdBy`: เติมด้วย `append` เมื่อรู้ค่า ถ้าไม่รู้ให้ถามเจ้าของก่อนปิด หรือบันทึก `blockers` `["ถามเจ้าของ: …"]` และแจ้งในสรุปข้อ 8 ว่ายังรอคำตอบ งาน `stale` ให้ยืนยันสถานะจริงหรือปิดตามหลักฐาน
3. ใช้ `python3 scripts/task_log.py append` ใส่ `event: session_end` สำหรับงานที่ `touched` พบและมีงานจริงใน session นี้ (ไม่ใส่ให้งานที่ไม่ได้แตะ) ตาม [วิธีบันทึกใน WORKFLOW.md](../../../WORKFLOW.md#task-log) ใช้ taskId เดิม งานค้างใส่ lastAction และ blockers ตามจริง งานที่เปลี่ยนมือโดยไม่ผ่านตัวห่อให้บันทึก handover งานที่ผ่าน gate จึงใช้ completed พร้อม completedBy {role, engine} ของ agent ที่ทำจริง ตัวช่วยเติมเวลาให้ จากนั้นรัน `python3 scripts/task_log.py check` แล้วอัปเดต `context/session-state.json` พร้อม independentQa ของงานปัจจุบัน ใช้ absolute path ของ script เมื่อ cwd อยู่ที่อื่น
4. บันทึกการตัดสินใจและบทเรียนที่มีหลักฐานลง memories/ เป็นไฟล์แยก แล้วเพิ่มบรรทัดชี้ใน memories/MEMORY.md ไม่บันทึกสิ่งที่ repo หรือ git บอกอยู่แล้ว
5. ปรับ persona, coordination, skill หรือ shared rules เฉพาะ lesson ที่มีหลักฐานจาก session นี้ กฎกลางแก้ที่ WORKFLOW.md หรือ interconnect/ ไม่ทำสำเนากฎคนละชุด
   - เขียนกฎหรือบทเรียนของทีมต่อท้ายไฟล์ใต้บรรทัด `local additions` เท่านั้น ห้ามแก้ข้อความของ package เหนือบรรทัดนั้น (ดู [กฎของทีมและ aw upgrade](../../../WORKFLOW.md#กฎของทีมและ-aw-upgrade))
6. ถ้างานจะไปต่อในอีก runtime หรืออีกวัน ให้เขียน handoff จาก context/handoff.template.md ให้ครบ goal, ownership, source version, สิ่งที่ทำและยังไม่ทำ, ผล QA และคำสั่งถัดไป
7. ถ้ามีโฟลเดอร์ `office/` ให้อัปเดต `.office/context/notes.md` เป็นสรุป decision และ next step ไม่มีข้อมูลส่วนบุคคล แล้วรัน `aw handoff` **แบบไม่ใส่ option** (ไม่มี `aw` ให้ใช้ `node office/bin/handoff.mjs` แบบไม่ใส่ option เช่นกัน) คำสั่งนี้แค่เขียนไฟล์ `.office/context/handoff.md` ห้ามใส่ `--to` และห้ามใช้ `aw handoff continue` หรือคำสั่งใดที่เปิด agent หรือ engine ใหม่ ถ้าคำสั่งถูกปฏิเสธให้ข้ามไป (office เขียน handoff ให้เองเมื่อ turn จบ) ถ้าไม่มี office ให้ข้ามข้อนี้
8. สรุปให้ผู้ใช้: งานที่เสร็จ งานค้างพร้อมเหตุผล ความเสี่ยงหรือสิ่งที่ยังไม่ตรวจ และสิ่งที่ต้องตัดสินใจต่อ และ batch ที่ยัง active/paused (`python3 scripts/task_log.py batch list` / `batch status`: เหลือกี่รายการ เหตุที่พัก) ห้ามปิดเงียบ ๆ — ถ้าจะสลับค่ายให้บอก batch id และ `batch adopt`
9. ไม่ commit หรือ push โดยอัตโนมัติจากการปิด session หากเขียนไฟล์ไม่ได้ ให้คืนชุดข้อความอัปเดตและ handoff พร้อมบอกตรง ๆ ว่ายังไม่ได้บันทึกลง repo

การปิด session ไม่เริ่มงานใหม่: ห้าม dispatch teammate (`aw spawn`, Agent tool, `spawn_agent`) และห้ามเปิด session หรือ engine ต่อ การทำงานต่ออีก engine ผู้ใช้เป็นคนสั่งเองเท่านั้น

ห้ามรายงานว่า QA ผ่านถ้าไม่มี reviewer อิสระตรวจจริง การตรวจตนเองให้ระบุว่าเป็น self-review และ gate ยัง pending

ไฟล์ทักษะนี้ใน `.agents/skills/` และ `.claude/skills/` ต้องตรงกัน แก้คู่เมื่อเปลี่ยน wrapper ส่วนกฎหลักแก้ที่ WORKFLOW.md

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
