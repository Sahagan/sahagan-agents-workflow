# Multi-Agent Coordination Protocol

กฎทีมอยู่ที่ [WORKFLOW.md](../WORKFLOW.md) เอกสารนี้ระบุ routing และ task packet ร่วมทุก runtime ใช้ [นโยบายโมเดลและงบ](model-budget-policy.md) ก่อน dispatch วิธีเรียก native, CLI หรือ manual อยู่ที่ [runtime adapters](runtime-adapters.md)

## Roles และสิทธิ์

| Role | เขียนได้ | ตรวจหรือให้คำตัดสิน |
|---|---|---|
| อั่งเปา | coordination, state, log, memory และงาน deterministic ที่ตรวจสอบได้ | scope, delegation, synthesis |
| พายุ | code เฉพาะไฟล์ใน ownership | architecture และ implementation |
| ติ่มซำ | UI และ design ตาม scope | UX และ accessibility |
| โบนัส | research reports | research, source และ codebase archaeology |
| ใต้ฝุ่น | ไม่เขียนไฟล์; คืนรายงานให้ orchestrator | independent QA |

หาก runtime บังคับสิทธิ์ write เฉพาะ report ไม่ได้ ให้ reviewer คืนข้อความให้อั่งเปาบันทึก การกำหนด role ไม่ใช่ sandbox ดูขอบเขตเครื่องมือจริงใน adapter โครงการที่มี role เพิ่ม ให้เพิ่มไฟล์ใน `persona/` และเพิ่มแถวในตารางนี้พร้อมกัน

## Routing Decision Rules

- Research, ข้อมูลภายนอก, เทียบเครื่องมือ, ขุด codebase → โบนัส ก่อน แล้วพายุหากต้อง implement
- API, schema, architecture, implement, debug, refactor → พายุ
- UI, layout, design system, accessibility → ติ่มซำ
- งาน backend และ frontend รวมกัน → พายุ แล้วติ่มซำ แล้วใต้ฝุ่นตรวจ; เปลี่ยนเป็นขนานเฉพาะเมื่อมีเหตุผลและข้อยกเว้นงบที่บันทึกไว้
- Code, security หรือ quality gate → ใต้ฝุ่น
- งาน deterministic ที่ตรวจสอบได้ด้วยสคริปต์ เช่น sync ไฟล์ที่ derive มา หรือแทนที่ข้อความ verbatim ที่ผู้ใช้ส่งมาครบทุกบรรทัด → อั่งเปาทำเองได้ ไม่ต้องเปิด worker แต่ยังส่งใต้ฝุ่นตรวจ
- อั่งเปาไม่ค้นเว็บเอง ให้ส่งโบนัส และไม่ implement เอง ให้ส่งพายุ

แถวที่ขึ้นต้นด้วยชื่อโครงการเป็นกฎเฉพาะโครงการนั้น ใช้เมื่อ project root ตรงกับทะเบียนใน WORKFLOW.md เท่านั้น

## Planning Gate

ก่อนมอบหมาย ประกาศ role map, scope, ownership และ dependency ให้ผู้ใช้เห็น งานที่ได้รับอนุญาตแล้วเริ่มได้โดยไม่ขออนุมัติแผนซ้ำ ถ้าต้องตัดสินเรื่องนอก scope ให้ทำส่วนที่อนุญาตก่อนแล้วถามเฉพาะจุดที่ยังขาด

ทุก agent ต้องรู้ว่ามีคนอื่นอยู่ใน workspace ห้าม revert งานของผู้อื่น ใช้ native agents เมื่อมี ถ้าไม่มีให้เลือก CLI bridge หรือส่ง task packet ไป chat แยกตาม capability จริง ไม่ใช้ชื่อ tool ของอีก runtime

## Task Packet

```text
Task ID / goal:
Role / persona (absolute path หรือแนบเนื้อหา):
Workflow root / project root:
Shared rules / skill / source files และ version:
Category (หมวดงานในตารางโมเดล) / model / reasoning จากตาราง; ไม่ inherit จากตัวหลัก; override ต้องมีเหตุผล:
Budget: task เดิม / dispatch ที่ใช้แล้ว / premium reason / billing basis / stop condition:
Work mode: write / revise / expand / deterministic / review
Access mode: readonly / write (คุม filesystem และ tools ของ runtime; review ต้อง readonly, write/revise/expand ต้อง write, deterministic ใช้ได้ทั้งสองแบบ)
Owned files / reports; agent อื่นและ ownership ของเขา:
User decisions / authorization / constraints:
Expected artifact หรือ stdout report:
Acceptance criteria / checks:
Output: concise report + JSON ตาม WORKFLOW.md
```

ผู้รับใช้ worker contract พร้อม role brief ที่รักษาข้อบังคับ หรืออ่าน persona เฉพาะส่วนที่จำเป็น แล้วทำ task ให้จบเป็น leaf ห้ามเรียก agents หรือ CLI ต่อ แม้ปลายทางจะเป็นอีกค่าย ถ้า role ไม่มีใน native registry ใช้ generic agent พร้อม role brief ได้ ไม่จำเป็นต้องเพิ่มชื่อ role ใน config ทุกครั้ง

## Parallel และ review

ค่าเริ่มต้นเปิดลูกหนึ่งตัวต่อครั้งรวม native และ cross-CLI ผู้ควบคุมทั้งสองค่ายเรียก `scripts/agent_bridge.py` เดียวกันเมื่อส่งข้าม CLI; ห้ามสร้างสายเรียกซ้อนกลับมาที่ค่ายเดิม ข้ามค่ายได้โดยลูกคืนผลให้ผู้ควบคุมก่อนเท่านั้น งานค้นเล็กที่เครื่องมือทำได้ไม่ต้องเปิด agent เพิ่ม

แบ่งไฟล์ก่อนเริ่ม shared และ derived files มี writer เดียว อย่า merge หรือ regenerate ก่อนผู้เขียนทุก batch เสร็จจริง งานที่ชนไฟล์ให้เรียงลำดับหรือใช้ worktree เมื่อเหมาะสม และตรวจ absolute paths กัน agent หลุดไปแก้ repo หลัก

QA รับ diff หรือไฟล์รุ่นล่าสุดพร้อม requirement และผล checks จากผู้ทำงาน แต่ไม่รับคำชี้นำให้รับรองผ่าน ไม่ให้ writer ตรวจงานตัวเองแล้วนับเป็น independent QA ถ้าไม่มี reviewer ให้ระบุว่าเป็น self-review และ gate ยัง pending ตามจริง

## State และความเห็นต่าง

ใช้ schema ที่ [state template](../context/session-state.template.json) และผล JSON ตาม WORKFLOW.md task log เป็น append-only; เลือก record ล่าสุดต่อ taskId ก่อนนับงานค้าง snapshot เก่าต้องเทียบ timestamp, log และไฟล์จริง

เมื่อทีมเห็นต่าง ให้แยกหลักฐานออกจากความเห็น ยึด requirement และคำตัดสินของผู้ใช้ บันทึกเหตุผลไว้ใน handoff หรือ memory ถ้าคำตัดสินนั้นกระทบงานต่อไป

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
