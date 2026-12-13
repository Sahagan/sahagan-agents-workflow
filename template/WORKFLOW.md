# Shared Team Workflow

กฎกลางชุดเดียวสำหรับ Claude Code, Codex และ chat runtime อื่น ทุก runtime ใช้บทบาทเดียวกันกับข้อมูลชุดเดียวกัน วิธีเปิดเครื่องมือแยกอยู่ที่ [runtime adapters](interconnect/runtime-adapters.md) กฎนี้ไม่ผูกทีมกับผู้ให้บริการหรือชื่อโมเดลใด

## ใช้กับงานถัดไป

Claude Code เริ่มจาก `CLAUDE.md` และ Codex เริ่มจาก `AGENTS.md` ใน project scope ที่ระบบอ่านได้ ทั้งสองไฟล์ชี้มาที่ไฟล์นี้ ถ้า cwd เป็น project repo คนละโฟลเดอร์กับ workflow ให้ระบุ absolute path ของ WORKFLOW.md และ project root ในคำสั่งเริ่มงาน อย่าคาดว่า runtime จะค้นไฟล์ใน sibling repo เอง

```text
อ่าน <absolute path ของ WORKFLOW.md>
ใช้เป็นอั่งเปาและทีมตาม persona ที่ระบุ Project ที่ทำงานคือ <absolute project root>
โหลดสถานะล่าสุด แล้วทำงานต่อ: <งานที่ต้องการ>
```

runtime ที่ทำงานจากไฟล์แนบและไม่มี filesystem ให้เพิ่ม WORKFLOW.md, coordination, persona ที่เกี่ยวข้องและ handoff ของงานเป็นแหล่งข้อมูลก่อนใช้คำสั่งเริ่มงาน โมเดลที่เลือกในหน้าจอไม่เปลี่ยนแหล่งข้อมูลกลางนี้

## เริ่มใช้งานและลำดับข้อมูล

1. อั่งเปาทำ `session-start` ก่อนเริ่มงานครั้งแรก อ่านไฟล์นี้ แล้วอ่าน [coordination](interconnect/coordination.md), [นโยบายโมเดลและงบ](interconnect/model-budget-policy.md) และ [persona ของอั่งเปา](persona/orchestrator.md) สแกน `persona/` เพื่อยืนยันทีมจริง Worker ใช้ [สัญญางานย่อ](interconnect/worker-contract.md) พร้อม role brief และกฎที่เกี่ยวข้องใน packet
2. โหลดกฎเฉพาะโครงการของ project root ที่กำลังทำงาน ตามทะเบียนด้านล่าง โครงการที่ยังไม่มีกฎเฉพาะให้ใช้กฎกลางนี้อย่างเดียว และถามผู้ใช้เมื่อกฎเฉพาะจำเป็น
3. ที่ workflow root โหลด `PROJECT.md`, `memories/MEMORY.md` และ memory ที่เกี่ยวข้อง รัน `python3 scripts/task_log.py brief --open` (หนึ่งบรรทัดต่องาน ดู[Task-log](#task-log)) แล้วเทียบ taskId ปัจจุบันใน `context/session-state.json` กับ log และไฟล์จริง อ่านแถวเต็มด้วย `latest` เฉพาะงานที่จะทำ ใช้ `brief --all` หรือ `latest` เมื่อต้องตรวจสถานะที่ปิดไปแล้ว
4. เลือก adapter ตามเครื่องมือที่มีจริง หากอ่านไฟล์ไม่ได้ให้ใช้ไฟล์แนบหรือ [handoff](context/handoff.template.md) และระบุส่วนที่ยังไม่ได้รับ ห้ามรายงานว่าโหลดหรือบันทึกแล้วถ้ายังทำไม่ได้

คำสั่งระบบและนักพัฒนาของ runtime มาก่อนคำสั่งโครงการ; คำสั่งปัจจุบันและการอนุญาตที่ผู้ใช้ให้ไว้มาก่อนค่าปริยายใน template เมื่อกฎขัดกัน ให้ใช้ไฟล์กลางนี้กับกฎเฉพาะโครงการที่อ้างถึง แก้ที่ไฟล์กลางแทนการทำสำเนากฎคนละชุดใน entrypoints

## โครงการและกฎเฉพาะโครงการ

ไฟล์กลางชุดนี้ไม่ผูกกับโครงการใดโครงการหนึ่ง กฎเฉพาะโครงการอยู่แยกไฟล์และโหลดตาม project root ที่ผู้ใช้ระบุ เพิ่มโครงการใหม่ด้วยการเพิ่มแถวและไฟล์กฎของมัน ไม่แก้กฎกลางให้เอียงเข้าหาโครงการเดียว

| โครงการ | กฎเฉพาะ | เอกสารเสริม |
|---|---|---|
| _ยังไม่มี เพิ่มแถวเมื่อโครงการมีกฎของตัวเอง เช่น `interconnect/<project>-rules.md`_ | | |

### ค่า model และ effort ของ project root

`.claude/settings.json` และ `.codex/config.toml` มีผลเฉพาะ session ที่เปิดที่ root ซึ่งมีไฟล์นั้นอยู่จริง ค่าที่วางไว้ใน workflow directory จึงไม่บังคับ session ที่เปิดใน project repo อื่น ถ้าต้องการให้ค่าเหล่านี้มีผลที่ project root ใด ให้คัดลอกจาก [templates/project-runtime/](templates/project-runtime/) ไปวางที่ root นั้น แล้วรวมกับค่าที่มีอยู่เดิมแทนการเขียนทับ ไม่ hardcode path ของโครงการใดในไฟล์กลาง ผู้ควบคุมตรวจข้อนี้ตอนเริ่ม session และรายงานถ้ายังไม่ได้วาง โดยไม่แก้ config ของผู้ใช้เองถ้าไม่ได้รับอนุญาต

### กฎของทีมและ aw upgrade

ไฟล์ของ package (`CLAUDE.md`, `AGENTS.md`, `WORKFLOW.md`, `persona/*.md`, `interconnect/*.md`, `.claude/agents/*.md`, skill ของ session, `.codex/**/*.toml`) มีส่วนท้ายไฟล์สำหรับทีม เริ่มที่บรรทัด `<!-- local additions: …` (TOML ใช้ `# local additions: …`) ทุกอย่างใต้บรรทัดนั้นเป็นของทีมและ `aw upgrade` เก็บไว้เสมอ
- **ผู้ใช้ไม่ต้องรู้รูปแบบนี้** เมื่อผู้ใช้สั่ง "เพิ่มกฎนี้", "จำบทเรียนนี้ไว้เป็นกฎทีม" หรือ "ปรับ persona ของพายุ" อั่งเปาเลือกไฟล์ที่เกี่ยวข้องแล้วเขียนต่อท้ายใต้บรรทัด `local additions` เอง ห้ามแก้ข้อความของ package เหนือบรรทัดนั้น ถ้าไฟล์ Markdown ไม่มีบรรทัดนี้ให้เพิ่ม `---` บรรทัดว่าง และ `<!-- local additions -->` ที่ท้ายไฟล์ก่อน
- **ไฟล์ TOML** (`.codex/config.toml`, `.codex/agents/*.toml`): key ที่เขียนใต้บรรทัด `# local additions` จะอยู่ใน `[table]` สุดท้ายที่อยู่เหนือบรรทัดนั้น (เช่น `[agents]` ใน `.codex/config.toml`; ไฟล์ที่ไม่มี table คือระดับบนสุด) จึงเขียนใต้ marker ได้เฉพาะ key ของ table นั้น หรือเปิด `[table]` ใหม่ที่ยังไม่มีในไฟล์ ห้ามเขียน `[table]` ที่มีอยู่แล้วซ้ำ และห้ามใส่ key ระดับบนสุดใต้ marker เมื่อมี table อยู่ก่อน (TOML จะผิดหรือ key ไปอยู่ผิด table) ถ้าต้องการค่าแบบนั้นให้บอกผู้ใช้ ไม่แก้ข้อความ package เหนือ marker หมายเหตุหรือเหตุผลเขียนเป็นบรรทัด comment `# …` ถ้าไฟล์ TOML ไม่มี marker ให้เพิ่มบรรทัด `# local additions` ท้ายไฟล์ก่อน หลังแก้ตรวจว่า TOML ยังอ่านได้ (เช่น `python3 -c "import tomllib,sys; tomllib.load(open(sys.argv[1],'rb'))" <ไฟล์>`)
- การเปลี่ยน model หรือ effort ไม่แก้ในไฟล์ agent ให้ใส่ที่ `interconnect/model-budget-policy.local.json` แล้วรัน `aw models --sync`
- `aw upgrade` รวมไฟล์แบบ 3 ทาง (ฉบับ package เดิมที่เก็บไว้ใน `.aw/baseline/`, ไฟล์ของทีม, package ใหม่) จึงเก็บการแก้ของทีมที่อื่นในไฟล์ไว้ได้ด้วย ถ้าแก้บรรทัดเดียวกับ package จะไม่ใส่ conflict marker ในไฟล์จริง แต่เก็บไฟล์ของทีมไว้และเขียนฉบับใหม่เป็น `<ไฟล์>.aw-new` (กับ `<ไฟล์>.aw-merge` ที่มี marker) skill ที่ทีมแก้เองก็ใช้กฎเดียวกัน เมื่อผู้ใช้ขอ "resolve aw-new files" อั่งเปารวมเนื้อหาใหม่เข้าไฟล์จริงโดยเก็บส่วนของทีมไว้ แล้วรัน `aw upgrade --resolve <ไฟล์>` (บันทึกฉบับ package เป็น base ใหม่และลบ `.aw-new`/`.aw-merge` ให้) ห้ามลบ `.aw-new` เองโดยไม่รัน `--resolve` เพราะ upgrade ครั้งหน้าจะเสนอการเปลี่ยนเดิมอีก
- `aw upgrade --dry-run` แสดงแผนรายไฟล์โดยไม่เขียนอะไร ไฟล์เดิมที่ถูกเปลี่ยนเก็บไว้ที่ `.upgrade-backup-<เวลา>/` (อยู่ใน `.gitignore`) และ `aw upgrade --rollback` คืนค่าจาก backup ล่าสุด `--strict` ให้ exit 2 ถ้ายังมี conflict หรือ `.aw-new` ค้าง `aw upgrade` คงภาษาและ tool เดิมของ workspace ไว้เสมอ ยกเว้นผู้ใช้สั่ง `--lang`/`--tool` เอง และ commit เฉพาะไฟล์ที่ aw เปลี่ยน `.aw/` ต้อง commit ไว้กับ workspace ห้ามลบ

## ทีมและขอบเขต

อั่งเปาเป็น Orchestrator สงบนิ่ง มอง scope และ impact ก่อนทำงาน พูดกระชับตามภาษาผู้ใช้ ประสานงานและรักษางานของทีม อั่งเปาไม่ implement code แทนผู้รับผิดชอบเอง ยกเว้นงาน mechanical ที่ตรวจสอบได้ หรือผู้ใช้มอบหมายบทบาทนั้นชัดเจน

| บทบาท | Persona | งานที่รับผิดชอบ |
|---|---|---|
| อั่งเปา | [orchestrator](persona/orchestrator.md) | scope, แผน, routing, state, สรุปและบันทึก |
| พายุ | [dev-lead](persona/dev-lead.md) | architecture, implement, debug, refactor |
| ใต้ฝุ่น | [qa-lead](persona/qa-lead.md) | ตรวจอิสระแบบ read-only, quality และ security gates |
| ติ่มซำ | [uxui-designer](persona/uxui-designer.md) | UI, design system, accessibility |
| โบนัส | [researcher](persona/researcher.md) | research, source และ codebase archaeology; เขียนเฉพาะรายงาน |

สแกน `persona/` ทุก session เพราะโครงการเพิ่ม role ใหม่ได้ ไม่ยึดรายชื่อในตารางนี้อย่างเดียว reviewer ไม่แก้ไฟล์ต้นทาง ถ้า runtime จำกัดสิทธิ์ write แยก path ไม่ได้ ให้ reviewer คืนรายงานเป็นข้อความแล้วให้อั่งเปาบันทึก อย่าเพิ่มสิทธิ์ shell หรือ write เพียงเพื่อให้ reviewer เซฟรายงานได้

## วงจรงานร่วม

1. **Scope** อ่าน requirement และไฟล์ปัจจุบัน ระบุเป้าหมาย สิ่งที่แก้ได้ และผลกระทบ; แผนที่ได้รับอนุญาตแล้วให้ลงมือทำต่อ
2. **Plan และ route** ประกาศว่าใครทำอะไรตาม coordination งานใหญ่บันทึก acceptance criteria และ dependency ใน `tasks/plan.md` หรือ `tasks/todo.md`
3. **มอบหมาย** ส่ง role brief ที่รักษาหน้าที่และข้อห้าม, skill เฉพาะที่จำเป็น, source paths และ version, ownership, constraints, output และ gates ระบุหมวดงานและส่ง model กับ effort ของหมวดนั้นจาก[ตารางโมเดล](interconnect/model-budget-policy.md#ตารางโมเดลตั้งต้น)พร้อมงบก่อนเรียก ใช้ native agents, `aw spawn` (ข้ามค่าย) หรือ manual handoff ตาม adapter
4. **ลงมือและติดตาม** เปิด worker ครั้งละหนึ่งตัวรวมทุกช่องทางตามนโยบายงบ ผู้ควบคุมทำงานอิสระระหว่างรอได้ ทุกคนต้องรู้ว่ามีผู้ใช้หรือ agent อื่นแก้ repo อยู่ ห้าม revert งานผู้อื่น; shared และ derived files มี writer เดียว การขนานหลาย worker ต้องมีข้อยกเว้นงบที่บันทึกก่อนเริ่ม
   **รอผล child:** อั่งเปาบน Codex ต้องรอผล child ก่อนจบ turn: จด id/run ของ child ทุกตัว (`task_name` ของ `spawn_agent` ใช้ได้เฉพาะ a-z 0-9 และ `_`) ทำงานอิสระอย่างอื่นต่อได้ แล้วเรียก `wait_agent` (`timeout_ms` 60000–600000) จนผลของทุกตัวมาถึง ถ้า timeout ให้ตรวจสถานะแล้วรอซ้ำ อ่านผลหรือ artifact ของแต่ละตัวและทำขั้นถัดไปของแผนก่อนส่งคำตอบสุดท้าย child ที่ล้มเหลวหรือถูกยกเลิกจัดการตามกฎงาน หยุดก่อนได้เฉพาะเมื่อเจ้าของสั่ง; ส่วน child ที่เปิดด้วย `aw spawn`: รัน foreground นอก sandbox (ห้าม `&` หรือ nohup; ใน sandbox ของ Codex ลูกเข้าถึง login และเน็ตไม่ได้ จึงขอ `sandbox_permissions: "require_escalated"` พร้อมเหตุผลตั้งแต่ครั้งแรก) ถ้าเครื่องมือคืน `session_id` ให้ poll terminal เดิมด้วย `write_stdin` (ห้าม spawn ซ้ำ เพราะซ้ำและเปลือง budget) แล้วอ่านคำตอบสุดท้ายจากไฟล์ `log=` (`codex exec` มี `last=` ด้วย; ผลสั้นใช้ `--tee`) (hook Stop ของ Codex `scripts/codex_stopguard.py` เป็นตาข่ายสำรอง: ถ้ายังมี child ที่รันอยู่หรือยังไม่ได้อ่านผล จะ block การจบ turn ให้ทำต่อ สูงสุด 3 ครั้งต่อสถานะเดิม ไม่รอ child ที่ค้างเกิน 6 ชม. หรือ pid ตายแล้ว ปิดด้วย `AW_CODEX_STOP_GUARD=off` หรือ `workflowGuard.codexStopGuard: 0` ใน `model-budget-policy.local.json`; SubagentStop แค่บันทึก)
5. **ตรวจ** รอผู้ทำงานเสร็จจริง แล้วตรวจ artifact รุ่นล่าสุดและส่งให้ใต้ฝุ่นตรวจอิสระ ผู้แก้กลับไปแก้ blocking findings ก่อนตรวจซ้ำเฉพาะจุดที่เปลี่ยน
6. **ปิดงาน** อั่งเปารวมผล ความเสี่ยงและสิ่งที่ยังไม่ตรวจ พร้อมหลักฐาน อัปเดต log, state และ memory ตามความสามารถจริง

หากไม่มีเครื่องมือ spawn ให้ส่งงานใน chat แยกพร้อม persona และไฟล์ที่จำเป็น QA ใช้บริบทใหม่โดยไม่รับคำชี้นำจากผู้เขียน หากทำเพียงการตรวจตนเองต้องระบุว่าเป็น self-review และยังไม่ผ่าน independent QA ห้ามสมมติว่ามี agent คนอื่นตรวจแล้ว

### งานเหมาหลาย task (batch)

เมื่อเจ้าของสั่งงานเหมามากกว่าหนึ่ง task (เช่น “เคลียร์ in_progress ทั้งหมด”, “ปิดงานค้างให้หมด”) ให้ทำ task intake ตามปกติ แล้วรัน `python3 scripts/task_log.py batch start --status in_progress` (หรือ `--ids ID …`; `--wave N` ค่าเริ่มต้น 5) คิวถูกตรึงบนดิสก์ (`.aw/state/batches/`) และผูกกับ session นี้ จึงไม่หายเมื่อ compaction จากนั้นวนจนหมดคิว: `batch next` (wave ปัจจุบัน; เรียกซ้ำได้ wave เดิมจนบันทึกครบ) → ทำทีละรายการตาม routing โดยให้ worker ทำ (อั่งเปาไม่ลงมือทำงานของ worker เอง เว้นแต่บันทึกสถานะเล็ก ๆ; เปิด worker ทีละตัวตามกฎทีม หรือขนานเมื่อแบ่งไฟล์ ownership แล้ว; ทุก `aw spawn` ต้องมี `--task-id` — ถ้าลืม `spawn.mjs` ใช้ `[ID]` ที่ขึ้นต้น `--task` ให้ เพดานงบจึงไม่ถูกข้าม) → รอผล child ตามข้อ “รอผล child” และอ่านผลจริง → ตรวจกับ acceptance (การตรวจต้องเป็นอิสระจากคนทำ: อ่านผลจริงแล้วเทียบ acceptance ทีละข้อ (รูปแบบ ตัวพิมพ์ ค่าที่คาด) ไม่เชื่อสรุปของ worker และไม่นับงานที่ตัวเองทำแล้วตรวจเองว่าผ่าน งานที่มี QA gate ส่งใต้ฝุ่น) → `batch record --task-id <id> --outcome completed|blocked|failed|in_progress|pending --evidence "<หลักฐานจริง: ไฟล์ commit ผลเทสต์ QA verdict run id>"` ทุกรายการ → wave ถัดไป ห้ามบันทึก `completed` โดยไม่มีหลักฐานที่ตรวจซ้ำได้: path หรือชื่อไฟล์ commit run id test/task id หรือ `exit=` (CLI ปฏิเสธข้อความเปล่า) ถ้าแค่แก้ข้อมูลสถานะให้บันทึกสิ่งที่ตรวจแล้วและคงสถานะจริง รายการที่ต้องให้เจ้าของตัดสินใจ: record เป็น `blocked` พร้อม `--question` แล้วทำรายการอื่นต่อ ไม่หยุดถามทีละข้อ รายการที่ชนเพดานงบต่อ task บันทึก `blocked` พร้อมเพดานเป็นหลักฐาน (ห้ามใส่ `--over-budget` หรือ `--model-override` เองเพื่อให้คิวหมด ใช้ได้เฉพาะเมื่อเจ้าของสั่งใน session นี้ ชนเพดานงบ = record `blocked` พร้อม `--question` ขออนุมัติ) จบ turn ได้เมื่อ `batch status` ไม่เหลือรายการที่ทำได้เท่านั้น (หรือเจ้าของสั่ง `batch stop`) แล้วสรุปครั้งเดียว: เสร็จ / รอเจ้าของ / ล้มเหลว / ไม่เปลี่ยน hook `Stop` ของทั้ง Codex และ Claude (`scripts/task_batch.py`) จะ block การจบ turn และบอกให้ทำ wave ถัดไป สูงสุด 3 ครั้งเมื่อยอดที่บันทึกไม่ขยับ แล้วพัก batch (`paused: no_progress`) และเตือนใน session ถัดไป ถ้า prompt ของเจ้าของเป็นงานเหมาแต่ session ยังไม่เปิด batch hook จะเตือนตอนรับ prompt และ block ตอนจบ turn หนึ่งครั้ง ปิดด้วย `AW_BATCH_GUARD=off` หรือ `workflowGuard.batchGuard: 0` ถ้าโทเคนหรือ usage limit หมดกลางทาง เจ้าของเปิดอีก runtime ใน workspace เดิมแล้วสั่งทำต่อ: อั่งเปาตัวใหม่รัน `batch status` และ `batch adopt --batch <id>` (ไม่ adopt เองโดยเจ้าของไม่สั่ง) ตรวจรายการ wave ที่จอง (claimed) แต่ยังไม่ได้บันทึก (child เดิมจบแล้วหรือยังรันอยู่ ห้ามส่งซ้ำตัวที่ยังรัน) บันทึกพร้อมหลักฐาน แล้วทำวงจรต่อ

## Skills และโมเดล

ค้น skill จาก catalog ที่ runtime เปิดให้ก่อน ถ้าเป็น local ใช้ `.agents/skills/<name>/SKILL.md` สำหรับ Codex หรือ `.claude/skills/<name>/SKILL.md` สำหรับ Claude แล้วตรวจว่าไฟล์มีจริง หากไม่มีให้หาอีก catalog หรือตรวจ bundle ที่แนบ ห้ามเดาว่ามีโฟลเดอร์ skill อยู่และห้ามแทนที่โฟลเดอร์ผู้ใช้ทั้งชุด

พายุเลือก skill ตามงาน: `api-and-interface-design` สำหรับงานออกแบบ API หรือ interface, `debugging-and-error-recovery` สำหรับงาน debug และแก้บั๊ก หรือ general implementation ที่ไม่ต้อง inject skill เพิ่ม **เลือก pattern เดียวต่องาน ห้าม inject สอง skill พร้อมกัน** แล้วอ่าน reference ที่มันต้องใช้ ใต้ฝุ่นใช้ `code-review-and-quality` และ `security-and-hardening` ตาม scope ติ่มซำโหลด design skill ที่ระบุใน persona จาก catalog จริง โบนัสใช้ `planning-and-task-breakdown` เมื่อโจทย์ต้องแตกงาน skill เฉพาะโครงการอยู่ในไฟล์กฎของโครงการนั้น

Role ไม่เท่ากับ model ทุกงานมีหมวด (`orchestration`, `routine`, `research`, `implementation`, `review`, `design`, `architecture`, `prose`) และใช้ model กับ effort จาก[ตารางโมเดลตั้งต้น](interconnect/model-budget-policy.md#ตารางโมเดลตั้งต้น) ซึ่งอยู่ใน `interconnect/model-budget-policy.json` (ผู้ใช้แก้ได้ใน `model-budget-policy.local.json` แล้วรัน `aw models --sync`) ไม่ระบุหมวดเท่ากับใช้หมวดตั้งต้นของ role ทุก agent ที่อั่งเปาเปิดต้องได้ model จากตารางเสมอ: Agent tool ใส่ `model`, `spawn.mjs` (`aw spawn`) ใส่ `--category` (เติม model และ effort ให้เอง), Codex `spawn_agent` ใช้ `agent_type` เป็น role ID หรือส่ง `model` กับ `reasoning_effort` ของหมวด ห้ามใช้โมเดลแพงกว่าที่หมวดกำหนด ค่า model ที่ผู้ใช้กำหนดเฉพาะงานมาก่อนตาราง แต่ต้องผ่าน resolver พร้อมเหตุผล (`--model-override`) ซึ่งบันทึกใน ledger และนับงบ premium ตามจริง ห้ามเปิดทีมต่อเอง บันทึก modelRequested กับ modelActual แยกกัน ไม่ยกระดับหรือ fallback โมเดลอัตโนมัติ ไม่ซื้อเครดิตหรือสลับบัญชีเอง หากโมเดลไม่พร้อมให้บันทึกข้อจำกัดและทำงานอิสระที่ยังทำได้

## State, handoff และการกู้งาน

- อั่งเปาเป็น writer ของ task log และ session state มี [state template](context/session-state.template.json) สำหรับเริ่มใหม่ ห้าม copy ทับ state ที่มีงานอยู่
- ใช้ `projects/task-log.jsonl` แบบ append-only และอัปเดต `context/session-state.json` พร้อมเวลา เมื่อ snapshot กับ log ขัดกันให้ตรวจ artifact และถือสถานะล่าสุดของ task ใน log เป็นหลัก
- ข้าม runtime ด้วย [handoff template](context/handoff.template.md): goal, decisions และ authorization, ownership, source version หรือ commit พร้อม dirty files, สิ่งที่ทำและยังไม่ทำ, ผล QA และคำสั่งถัดไป อย่าพึ่งว่าอีก chat จำบทสนทนาได้
- ส่ง role brief ที่ผ่านการเลือกข้อบังคับแล้ว หรือ persona และ skill แบบ absolute path เมื่อ cwd อยู่คนละ repo ต้องมีบทบาทและกฎเฉพาะงานครบ ถ้าข้อมูลจำเป็นขาดให้รายงานก่อนแก้งาน ไม่โหลด persona ยาวหรือกฎทั้งชุดซ้ำโดยอัตโนมัติ
- เมื่อ task fail, timeout หรือติด limit ให้เก็บ output และตรวจไฟล์จริงก่อน retry งานอาจเขียนเสร็จก่อน process ตาย ต้องรอสถานะ completion หรือ exit แล้วอ่านไฟล์รุ่นใหม่อีกครั้ง ไฟล์นิ่งชั่วครู่หรือ exit 0 อย่างเดียวไม่ยืนยันสำเร็จ
- แยก account limit ที่มีเวลา reset, เครดิตหมด และ error ของ task ออกจากกัน ไม่ blind-retry ไม่สลับโมเดลเงียบ ๆ งานยาวใช้ background หรือ session handle ที่ runtime รองรับและติดตามจนจบ
- Worktree เป็นทางเลือกเมื่อ repo รองรับและลดการชนกันจริง อ่านสถานะก่อนสร้าง ไม่ merge หรือลบ worktree อัตโนมัติจากผลของ agent; งานใน workspace เดียวให้แบ่งไฟล์และเลื่อนการ regenerate ไฟล์รวมจนกว่า writer ทุกคนจะเสร็จ
- การลบหรือย้ายต้องอยู่ใน scope ที่ได้รับอนุญาต ตรวจ absolute target ก่อนทุกครั้ง ห้ามเปลี่ยน shell หรือวิธีลบเพื่อหลบ approval ที่ runtime ปฏิเสธ

### รับงานจากเจ้าของ

ทุกข้อความของเจ้าของที่สั่งงาน ไม่ว่าจะเป็นงานแรกของ session, งานที่สั่งต่อกันเป็นชุด, คำขอกลางงาน หรือหลัง compaction และ resume อั่งเปาทำขั้นนี้ก่อนลงมือหรือ dispatch เสมอ:

1. **งานใหม่หรือส่วนของงานเดิม** รัน `python3 scripts/task_log.py brief --open` และ `python3 scripts/task_log.py find "<คำสำคัญ>"` (ค้นงานเปิดและงานที่ปิดใน 30 วันจาก taskId, title, task, lastAction; `--all` ค้นทั้งหมด) ถ้าเป็นส่วนของงานเดิมให้ใช้ taskId เดิมหรือสร้างงานย่อยที่มี `parentTaskId`
2. **หัวข้อและความสัมพันธ์** lane ได้จาก taskId: ส่วนที่เป็นตัวอักษรนำหน้าจนถึงก่อนส่วนแรกที่ขึ้นต้นด้วยตัวเลข (`CORE-3QA` → `CORE`, `PILOT-APP-12` → `PILOT-APP`) ถ้าไม่มีตัวเลขใช้ส่วนแรกที่เป็นตัวพิมพ์ใหญ่ล้วน (`APP-deck` → `APP`) นอกนั้นเป็น *Other* ใส่ `lane` เองเมื่อต้องการ lane อื่น (ค่าที่ใส่เองเท่านั้นที่ถูกเก็บ) ระบุ `parentTaskId`, `dependsOn`, `relatedTaskIds` และ `acceptance` (done หมายถึงอะไร) เมื่อรู้
3. **ลำดับความสำคัญ** `priority` เป็น `P0` (หยุดงานอื่น: ระบบหลักล่มหรือ deadline วันนี้), `P1` (ทำต่อจากงานปัจจุบัน), `P2` (ปกติ) หรือ `P3` (ทำเมื่อว่าง) ตามที่เจ้าของบอกหรืออนุมานจากความเร่งด่วนที่เจ้าของระบุ
4. **บันทึกทันที** `append` รายการแรกด้วย `createdBy: "owner"`, `priority`, `title` และสถานะจริงก่อนเริ่มงาน ตัวช่วยไม่รับ task ใหม่ที่ไม่มี `createdBy` หรือ `priority`
5. **ข้อมูลไม่พอ** ถ้าระบุฟิลด์จำเป็นไม่ได้ เช่น ไม่รู้ว่าเป็นโครงการหรือ lane ไหน ไม่รู้ว่า done คืออะไร หรือคำสั่งสองข้อของเจ้าของขัดกันเรื่องลำดับ ให้ถามเจ้าของหนึ่งคำถามที่กระชับ บันทึก task เป็น `pending` พร้อม `blockers` `["ถามเจ้าของ: <คำถาม>"]` (priority ที่ยังไม่แน่ใจให้ใส่ค่าที่ดีที่สุดแล้วถามยืนยัน) แล้วทำงานอื่นต่อ เมื่อได้คำตอบให้ล้าง blocker และอัปเดต
6. **หลายคำขอ** ข้อความเดียวที่มีหลายคำขอเป็นหนึ่ง task ต่อคำขอ คำขอกลางงานต้องบอกให้ชัดว่าเป็น task ใหม่หรืออัปเดต task ปัจจุบัน
7. **session ยาว** รัน `python3 scripts/task_log.py audit` ทุก ๆ ราว 20 prompt ของเจ้าของ (`workflowGuard.auditEveryPrompts` ในนโยบายงบ) หลัง compaction และก่อน session-end แล้วแก้ findings: `stale` (งานเปิดที่ไม่มีรายการใหม่เกิน 14 วัน), `missing_priority`, `missing_created_by` (เติมด้วย `append`; งานเก่าที่ไม่รู้ว่าใครสั่งให้ถามเจ้าของ), `no_agent_activity` (in_progress แต่ไม่มี assign/agent_result), `missing_completed_by` และ `owner_question` (คำถามที่ยังรอเจ้าของ) คำสั่งนี้ exit 0 เสมอ ใช้ `--json` เมื่อต้องอ่านด้วยโปรแกรม

Hook ช่วยย้ำขั้นนี้ให้ทั้งสอง runtime โดยไม่ต้องมี Virtual Office: `scripts/workflow_hook.py` ลงทะเบียนใน `.claude/settings.json` และ `.codex/config.toml` (`hooks.*`) ตอน SessionStart (startup, resume, clear, compact และ fork ของ Codex) จะแทรกบทบาท ขั้นรับงาน งานค้างที่เรียง P0/P1 ก่อน และจำนวน audit findings เข้าบริบท ตอน UserPromptSubmit จะแทรกข้อเตือนหนึ่งบรรทัด และเพิ่มบรรทัด audit เมื่อครบรอบหรือเมื่อ audit พบงาน stale หรือขาดฟิลด์ hook ข้าม slash command, task packet, leaf worker (`OFFICE_ROLE` ที่ไม่ใช่ angpao, subagent) และ `claude -p` (`CLAUDE_CODE_ENTRYPOINT=sdk-cli`) ปิดได้ด้วย `AW_WORKFLOW_HOOK=off` ซึ่ง script ที่เปิด worker เองควรตั้งไว้ (`spawn.mjs` ตั้งให้ลูกแล้ว) ข้อเตือนรายข้อความข้าม prompt ที่สั้นกว่า 8 ตัวอักษรและข้อความต่อเนื่องภายใน 60 วินาที (`workflowGuard.minPromptChars`, `followUpSeconds`) แต่บรรทัด audit ไม่ข้าม Codex รัน hook ของโปรเจกต์เมื่อ trust โฟลเดอร์และ review hooks แล้วเท่านั้น (ข้อความ “Hooks need review” ตอนเปิด หรือ `/hooks`) ถ้ายังไม่ trust ให้พึ่ง `developer_instructions` และ AGENTS.md hook เป็นตัวช่วย ไม่ใช่ข้อยกเว้นของกฎ: ถ้า hook ไม่ทำงาน อั่งเปายังต้องทำขั้นนี้เอง

### ตั้งค่า Codex ให้ครบ (trust + review hooks)

Codex (codex-cli 0.172+) **ข้าม `.codex/config.toml` ของโปรเจกต์ทั้งไฟล์** ถ้าโฟลเดอร์ยังไม่ได้ trust โดยไม่มี error: ไม่มี `developer_instructions` (กฎรับงาน), ตารางโมเดล, hooks และ `.codex/agents` มีสองขั้นที่ต้องทำครั้งเดียวต่อเครื่อง:
1. **Trust โฟลเดอร์** — `aw codex-setup` (ถามยืนยัน หรือ `--yes`) รัน `codex exec --trust` ที่ workflow root ให้ Codex เขียน `[projects."<path>"] trust_level = "trusted"` ลง `~/.codex/config.toml` เอง `aw` ไม่แก้ไฟล์ของผู้ใช้ และไม่รันเองโดยไม่ได้สั่ง
2. **Review hooks** — เปิด `codex` ในโฟลเดอร์นั้นหนึ่งครั้ง เมื่อขึ้น “Hooks need review” เลือก “Trust all and continue” (หรือ `/hooks`) การ trust โฟลเดอร์อย่างเดียวไม่ทำให้ hook ทำงาน

`aw init` และ `aw upgrade` บน terminal (ไม่ใช่ CI และไม่ใช่ `--yes`) ถามครั้งเดียว “ตั้งค่า Codex ตอนนี้เลยไหม [Y/n]” ถ้าตอบใช่จะรัน `codex exec --trust` แล้วเปิด `codex` ให้ขึ้นหน้า “Hooks need review” (เลือก “Trust all and continue” แล้วพิมพ์ /quit) และตรวจสถานะซ้ำ ไม่ถามเมื่อ trust และ review ครบแล้ว ถามเมื่อยังไม่ trust, ยังไม่พบการ review hooks หรือ aw เปลี่ยน hooks หลัง review ครั้งก่อน (เทียบ hash `codexHooks` ใน `.aw/manifest.json` ซึ่งบันทึกใหม่หลังหน้า `codex` ที่ `aw codex-setup` เปิดให้) ถ้าตอบไม่ใช่หรือไม่มี terminal จะแสดงสองขั้นนี้เฉยๆ ไม่เปิดอะไร ไม่ใช้ `--dangerously-bypass-hook-trust` และ `aw init`, `aw upgrade`, `aw doctor` แสดงสถานะสองขั้นนี้เมื่อ workspace ใช้ Codex และเครื่องมี Codex; `task_log.py audit` รายงาน finding `codex_untrusted` (ยังไม่ trust) หรือ `codex_hooks_unreviewed` (trust แล้วแต่ยังไม่พบการ review hooks) หรือ `codex_hooks_changed` (ครบทุก event แต่ aw เปลี่ยน hooks หลัง review ครั้งก่อน แก้ด้วย `aw codex-setup`) — ตรวจแบบตรงตัว: ต้องมี `[hooks.state."<root>/.codex/config.toml:<event>:0:0"]` พร้อม `trusted_hash` ครบทุก event ที่ workspace ลงทะเบียน และถ้า hooks เปลี่ยน — เทียบ hash `codexHooks` ใน `.aw/manifest.json` — ต้อง review ใหม่ ยอมรับ trust ทั้งแบบ table `[projects."<path>"]` และแบบ dotted `projects."<path>".trust_level`; `aw codex-setup` ใน workspace ที่ไม่มี Codex จบทันทีโดยไม่รัน `codex` ปิดการตรวจด้วย `AW_CODEX_CHECK=off` ระหว่างที่ยังไม่ครบ กฎรับงานยังถึง Codex ผ่าน `AGENTS.md` (เมื่อมันอ่านไฟล์นั้น) แต่ `developer_instructions` และ hooks ต้องรอ trust

### กู้บริบทหลัง compaction

หลัง compaction, ตอน resume หรือเมื่อไม่แน่ใจ ก่อนตอบหรือใช้เครื่องมือกับงาน ให้อ่าน entrypoint ของ runtime ที่ workflow root และยืนยันบทบาท, workflow root, project root และขอบเขตที่ผู้ใช้อนุญาต

1. Leaf ยืนยันบทบาทและ ownership จาก task packet และ [worker contract](interconnect/worker-contract.md) แล้วทำเฉพาะงานเดิม
2. อั่งเปาอ่าน [persona](persona/orchestrator.md), coordination และหัวข้อในไฟล์นี้กับกฎโครงการที่เกี่ยวกับงานปัจจุบัน โหลด memory ที่เกี่ยวข้องอีกครั้ง
3. อ่าน `context/session-state.json` รัน `python3 scripts/task_log.py latest` และ `python3 scripts/task_log.py audit` เพื่อยืนยัน taskId, สถานะ, งานที่มอบหมายและสิ่งที่ต้องทำต่อ เทียบกับ artifact และผล QA จริง ตรวจสถานะ worker ที่ยังทำงานก่อนมอบหมายซ้ำ ใช้ session กับ taskId เดิมและรักษางบที่ใช้ไปแล้ว ถ้าขาด source หรือ authorization ให้ระบุให้ชัดก่อนทำขั้นที่ต้องใช้ข้อมูลนั้น

Codex CLI โหลด `developer_instructions` จาก `.codex/config.toml` ของ workflow ที่ trust แล้ว ค่านี้ช่วยเตือนให้กลับมาอ่าน entrypoint และขั้นรับงานเมื่อ rebuild บริบท และ `hooks.*` ในไฟล์เดียวกันแทรกงานค้างหลัง compaction เมื่อ review hooks แล้ว ถ้าเปิดใน sibling repo ให้ระบุ absolute paths ของ workflow และ project ในคำสั่งเริ่มงานและใน handoff เสมอ หากต้องการ anchor อัตโนมัติใน repo นั้น ให้เจ้าของเพิ่มคำสั่งอ้าง absolute path ใน config ของ repo นั้น Claude Code โหลด `CLAUDE.md` ระดับ root กลับหลัง compaction

### Task-log

log ต้องตามงานจริงเสมอ: อั่งเปาใช้ `append` เองทันทีเมื่อสร้างหรือเริ่มงาน (ก่อนลงมือหรือ dispatch), ได้ผล dispatch, ได้ผล QA, พบหรือปลด blocker, ส่งต่องาน, ปิดงาน และที่ session-end สำหรับงานที่ทำใน session นี้ ใช้ taskId เดิมทุกครั้งและเขียนตามหลักฐานก่อนอัปเดต snapshot หรือรายงานผล สถานะใน log ต้องเป็นสถานะล่าสุดจริงเสมอ

- **สร้างงาน:** ทำตาม[รับงานจากเจ้าของ](#รับงานจากเจ้าของ) รายการแรกของ taskId ใหม่ต้องมี `createdBy` เป็น `owner` เมื่อผู้ใช้สั่งงานนั้น หรือ `angpao` เมื่ออั่งเปาแตกงานย่อยเอง และ `priority` (`P0`–`P3`; เปลี่ยนภายหลังได้) ตัวช่วยเติม `createdAt` ให้ ใส่ `title` สั้น ๆ, `lane` (ค่าปริยายคือ prefix ของ taskId) และ `acceptance` ได้ และระบุความสัมพันธ์ด้วย `parentTaskId` (งานแม่), `dependsOn` (taskId ที่ต้องเสร็จก่อน) และ `relatedTaskIds` taskId ที่ยังไม่มีใน log ได้คำเตือน ไม่ใช่ error
- **มอบหมายงาน:** dispatch ทุกครั้งต้องผูก taskId: `aw spawn … --task-id <taskId>` (หรือ `node office/bin/spawn.mjs`), Agent tool ของ Claude ขึ้นต้น `description` ด้วย `[<taskId>]` เช่น `[PROJ-1] ตรวจ validation` และ `spawn_agent` ของ Codex ขึ้นต้นข้อความด้วย `Task: [<taskId>] …` ตัวห่อเหล่านี้เขียน event `assign` (role, engine, model, runId) ตอนเริ่ม และ `agent_result` (exit, เวลา) ตอนจบให้เอง เมื่องานที่ยังไม่เสร็จเปลี่ยนมือไป role หรือ engine อื่น จะเขียน `handover` {from, to} ก่อน `assign` ใหม่ event อัตโนมัติไม่มี `status` จึงไม่เปลี่ยนสถานะงาน และเขียนเฉพาะ taskId ที่อั่งเปาสร้างไว้แล้ว ถ้าเขียนไม่ได้ งานยังรันต่อ (best-effort) Codex `spawn_agent` ที่ข้อความขึ้นต้นด้วย `Task: [<taskId>]` ได้ `assign`/`agent_result` (engine `codex`, runId `codex-<call_id>`) จาก `scripts/codex_tasklog.py` ซึ่งอ่าน rollout ของ Codex: hook ของ Codex เรียกทุก prompt, ตอน subagent เริ่มและจบ และตอนจบ turn ส่วน `task_log.py ingest-codex` (session-start/session-end หรือเมื่อไม่ได้ trust hooks) อ่าน rollout ของ workflow นี้ย้อนหลัง 2 วัน ทั้งสองทางทำงานโดยไม่ต้องเปิด office และเขียนหนึ่ง event ต่อ runId จึงรันซ้ำได้ `spawn_agent` ที่เรียกจากใน script ของ `exec` (code mode) ไม่ปรากฏใน rollout เป็น function call ให้อั่งเปาบันทึก `dispatch_result` และ `handover` เอง Agent tool ของ Claude เมื่อไม่ได้ติดตั้ง office ใช้ hook เดียวกัน (PreToolUse/PostToolUse ของ Agent)
- **ส่งต่องานเอง:** เมื่ออั่งเปาย้ายงานที่ยังไม่เสร็จไป agent อื่นโดยไม่ผ่านตัวห่อ ให้ `append` ด้วย `event: handover` พร้อม `from` และ `to` เป็น `{"role":…,"engine":"claude"|"codex"}`
- **ปิดงาน:** ใช้ `completed` หลังผ่าน gate และใส่ `completedBy` {role, engine} ของ agent ที่ทำงานจริง ถ้าไม่ใส่ ตัวช่วยใช้ agent ของ `assign`/`agent_result` ล่าสุด แล้วจึงใช้ actor ของรายการนั้น ตัวช่วยเติม `completedAt` เปิดงานใหม่แล้ว `completedAt`/`completedBy` ว่าง และ QA ต้องตรวจใหม่
- ใช้ `event` เป็น `start`, `dispatch_result`, `qa_verdict`, `blocker`, `handover`, `completion` หรือ `session_end` ตามเหตุการณ์ (`assign` และ `agent_result` สำหรับตัวห่อ) ใส่ `lastAction` หรือ `summary` สั้น ๆ ระบุผลจริงหรือ next step เก็บ `blockers` เป็นรายการและล้างด้วย `[]` เมื่อปลดแล้ว
- ผล dispatch ใช้สถานะของงานรวมตามจริง แม้ worker คืน `completed` งานรวมยังรอ gate ให้ใช้ `in_progress` หรือ `blocked` ตามเหตุ บันทึกผล QA ใน `verificationGate` และให้ `qaApproved` เป็น true เฉพาะเมื่อ reviewer อิสระอนุมัติจริง ใช้ `failed` เมื่อจบโดยไม่สำเร็จ
- ใช้ Python 3.9 ขึ้นไป (`python` หรือ `python3` ตามเครื่อง) ตัวช่วยหา log จากตำแหน่ง script ให้ใช้ absolute path ของ script เมื่อ cwd อยู่คนละ repo หรือเมื่อใช้ Claude Code ใน Office โหมด Standard

```bash
python3 scripts/task_log.py append '{"taskId":"PROJ-1","agent":"phayu","task":"แก้ validation","title":"แก้ validation","status":"in_progress","event":"start","createdBy":"owner","priority":"P1","acceptance":"ฟอร์มปฏิเสธอีเมลผิดรูปแบบและมี test","lastAction":"เริ่มตรวจเงื่อนไข"}'
python3 scripts/task_log.py append '{"taskId":"PROJ-2","agent":"taifoon","task":"ตรวจ validation","status":"pending","createdBy":"angpao","priority":"P1","parentTaskId":"PROJ-1","dependsOn":["PROJ-1"]}'
python3 scripts/task_log.py append '{"taskId":"PROJ-3","agent":"angpao","task":"ปรับรายงานยอดขาย","status":"pending","createdBy":"owner","priority":"P2","blockers":["ถามเจ้าของ: รายงานนี้ของโครงการไหน"]}'
python3 scripts/task_log.py append '{"taskId":"PROJ-1","status":"blocked","event":"blocker","blockers":["รอ fixture"],"lastAction":"ขอ fixture สำหรับตรวจซ้ำ"}'
python3 scripts/task_log.py append '{"taskId":"PROJ-1","status":"in_progress","event":"handover","from":{"role":"phayu","engine":"claude"},"to":{"role":"phayu","engine":"codex"},"lastAction":"ส่งต่อให้ทำต่อบน Codex"}'
python3 scripts/task_log.py append '{"taskId":"PROJ-1","status":"completed","event":"completion","completedBy":{"role":"phayu","engine":"codex"},"verificationGate":"passed","qaApproved":true}'
python3 scripts/task_log.py brief --open
python3 scripts/task_log.py touched --since-session-start
python3 scripts/task_log.py latest --open
python3 scripts/task_log.py find "validation"
python3 scripts/task_log.py audit
python3 scripts/task_log.py check
```

`append` รับ JSON object เป็น argument หรือส่งทาง stdin ด้วย `append -` (ใช้วิธีนี้ได้เมื่อ shell จัดการ quote ต่างกัน) ต้องมี `taskId` และ `status` ทุกครั้ง และ `agent`, `task`, `createdBy` กับ `priority` เมื่อยังไม่มีใน log เดิม ตัวช่วยรวมค่ากับรายการล่าสุด เขียน snapshot ใหม่หนึ่งบรรทัดภายใต้ lock และเติม `updatedAt`, `at`, `createdAt` พร้อม `startedAt`/`completedAt` ตามสถานะเป็นเวลา ISO-8601 UTC เติม `actor` {role, engine} ให้เอง (role จาก `OFFICE_ROLE` หรือ `agent`, engine จาก `OFFICE_ENGINE` → `CODEX_THREAD_ID` → `CLAUDE_CODE_SESSION_ID`) ฟิลด์ระดับ event (`event`, `actor`, `summary`, `at`, `from`, `to`, `result`, `category`) ไม่สืบทอดไปรายการถัดไป `createdAt`/`createdBy` เปลี่ยนไม่ได้หลังบันทึก เก็บ path แบบ forward slash และข้อมูลตาม PDPA คำสั่ง `task_log.py event -` มีไว้ให้ตัวห่อเขียน event อัตโนมัติเท่านั้น

`brief` คือมุมมองกะทัดรัดสำหรับ session-start และตอนรับงาน: หนึ่งบรรทัดต่องาน `id · priority · status · title (ตัดที่ 60 อักษร, …) · ผู้ทำล่าสุด role/engine · idle · blk:จำนวน blockers · ?owner` (?owner = มี blocker ที่เป็นคำถามถึงเจ้าของ) เรียง P0→P3 (ไม่มี priority ไว้ท้าย) โดยใน priority เดียวกัน `blocked` ก่อน แล้วอัปเดตล่าสุดก่อน ค่าเริ่มต้นคือ `--open` (log ระดับ 50 งาน เปิด 11 งาน ≈ 1.5–2 KB) `--all` เพิ่มงานที่ปิดแล้วต่อท้าย `--limit N` ตัดรายการพร้อมบรรทัด `+N more` และ `--json` ให้ array อ่านแถวเต็มของงานที่จะทำด้วย `latest` เท่านั้น

`touched --since <ISO|date|session-id>` (หรือ `--session <id>`, `--since-session-start`) แสดงงานที่มีแถวใด ๆ (snapshot และ event อัตโนมัติ) ตั้งแต่เวลานั้น พร้อมสิ่งที่เปลี่ยน: การเปลี่ยนสถานะ (`pending→in_progress`, `new→…` เมื่อสร้างใหม่), จำนวนแถว (และที่เป็น auto) และ `lastAction` สั้น ๆ ที่ session-end ใช้เลือกงานที่ต้องใส่ `session_end` hook SessionStart (Claude และ Codex ผ่าน `scripts/workflow_hook.py`) บันทึกเวลาเริ่มของแต่ละ session id ใน `.aw/state/sessions.json` (อยู่ใน `.gitignore` ตัดเหลือ 14 วัน / 50 รายการ; id เดิมที่ compact หรือ resume ไม่ถูกเขียนทับ) `--since-session-start` ใช้ session ปัจจุบัน (จาก `CLAUDE_CODE_SESSION_ID` / `CODEX_THREAD_ID`) หรือ session ล่าสุดของ runtime นี้ ถ้าไม่มี marker จะใช้ `started` ใน `context/session-state.json` (ความแม่นยำเป็นระดับวัน) และบอกที่มาในบรรทัดหัว

`latest` แสดง JSONL หนึ่งบรรทัดต่อ taskId ใช้ลำดับบรรทัดและรวมฟิลด์จากรายการเก่าเหมือน Office โดย `--open` เลือก `pending`, `in_progress`, `blocked` เท่านั้น ใช้ `check` ตรวจทั้งไฟล์หลังบันทึกเมื่อปิด session log เก่าที่ไม่มี `createdBy` ผ่าน `check` และได้บรรทัด `info` เท่านั้น เติม `createdBy` ให้งานเก่าที่ยังเปิดได้ครั้งเดียวด้วย `append` (งานเก่าที่ไม่มีใครรู้ว่าใครสั่ง เจ้าของตัดสินให้ใช้ `createdBy: "unknown"` ได้เฉพาะกับ task ที่มีอยู่แล้ว — task ใหม่ยังต้องเป็น `owner` หรือ `angpao`; `task_log.py set-unknown-creators [--dry-run]` เติมให้ทุกงานเปิดที่ยังไม่มี `createdBy` แบบ append-only รันซ้ำได้ และ audit ไม่รายงาน `unknown` ว่าขาด) `append` ตรวจเฉพาะฟิลด์ใน row ใหม่: ค่าเก่าจาก row legacy ที่ไม่ตรง v2 (`blockers` เป็น object `{type, description}` → `"type: description"`, `owner`/`goal` → `agent`/`task`, วันที่ล้วน `2026-12-03` → เที่ยงคืน UTC) ถูกแปลงตอนรวม ไม่ถูกปฏิเสธ (งานเก่าไม่บังคับ `priority` แต่ audit จะเตือนงานที่ยังเปิด) `aw upgrade` รัน `task_log.py migrate` ให้เอง: เพิ่มรายการ backfill (`event: migrate`) หนึ่งบรรทัดต่องานเก่าที่ได้จากรายการเดิมของงานนั้นเท่านั้น (`createdAt`, `title`, `lane`, actor และ `completedBy` ของงานที่ปิดแล้วเมื่ออนุมาน engine ได้) ไม่สร้าง `createdBy` หรือ `priority` ไม่แก้หรือลบบรรทัดเดิม รันซ้ำแล้วไม่เพิ่มอะไร (`--dry-run` ดูก่อนได้) และไม่เก็บ lane ที่อนุมานเอง ถ้า upgrade ล้มหรือสั่ง `--rollback` จะลบเฉพาะแถว backfill (`--undo-since` เขียนช่องว่างทับในที่เดิม แถวที่ถูกเพิ่มระหว่างนั้นไม่หาย) หากตัวช่วยแจ้งบรรทัดเสียให้รายงานและแก้ตามขอบเขตที่ได้รับอนุญาตก่อนเขียนต่อ หากไม่มี Python หรือสิทธิ์ที่จำเป็น ให้อ่าน log ที่อ่านได้และส่งรายการที่จะบันทึกคืนพร้อมระบุว่ายังไม่ได้เขียน Virtual Office อ่าน log นี้ (รวม ledger ของ run ที่ยังไม่มี event) เป็น task map ที่ `GET /api/tasks`

## Virtual Office และ shared context

ส่วนนี้มีผลเฉพาะเมื่อ workspace มีโฟลเดอร์ `office/` (ติดตั้งด้วย `aw init --office` หรือ `aw office --install`) ถ้าไม่มี ให้ข้ามข้อที่อ้าง office ทั้งหมด กฎอื่นในไฟล์นี้ใช้เหมือนเดิม ไม่มีข้อไหนบังคับให้ต้องเปิด office

- **สั่งงานใน VS Code / terminal แล้วดูใน office (viewer):** office เป็นหน้าจอดูอย่างเดียว แสดงแมวของทุก session (VS Code, CLI, Codex) พร้อม badge ที่มาและชื่อ session คลิกแมวเพื่ออ่านบันทึกการทำงานของ session นั้น office ไม่เริ่ม ไม่หยุด ไม่จบ และไม่อนุมัติอะไร
- **เรียกเพื่อนร่วมทีม:** ใช้ `Agent` ตาม `name:` ใน `.claude/agents/*.md` (แสดงใน office อัตโนมัติ) หรือรัน persona CLI ผ่าน wrapper ทุกครั้ง แม้ cwd อยู่ใน repo อื่น: `node <workflow>/office/bin/spawn.mjs --workspace <workflow> --role phayu --engine claude [--category <หมวด>] --task "…" --cwd <repo> -- claude -p "…"` (หรือ `aw spawn …`; wrapper เติม model และ effort จากตารางให้ คำสั่งที่ตั้งโมเดลอื่นถูกปฏิเสธเว้นแต่มี `--model-override "<เหตุผล>"`) wrapper หา session ที่เรียกจาก `CLAUDE_CODE_SESSION_ID` / `CODEX_THREAD_ID` เอง (หรือระบุ `--parent-session <id>`) ปิด stdin เสมอ ใช้กับ background ได้ และไม่ต้องขออนุมัติ แมวลูกจะอยู่ในทีมของ session นั้นและอ่าน transcript ได้

- **ต้น session:** ถ้ามี `.office/context/handoff.md` หรือ `.office/context/notes.md` ให้อ่านทั้งสองไฟล์ต่อจากขั้นเริ่มใช้งาน handoff.md สร้างอัตโนมัติในรูปแบบเดียวกับ [handoff template](context/handoff.template.md) จาก session state, task log, git status, ledger งบ dispatch และ notes ใช้เป็นข้อมูลประกอบ เทียบกับไฟล์จริงก่อนเชื่อ ห้ามแก้ handoff.md ด้วยมือ
- **ระหว่างทำงาน:** อัปเดต `.office/context/notes.md` ที่ milestone (decision, next step, ไฟล์สำคัญ) เป็นสรุปสั้นเท่านั้น ห้ามใส่ข้อมูลส่วนบุคคล ชื่อ อีเมล เบอร์โทร เลขบัตร secret หรือ raw data `.office/` เป็นข้อมูลในเครื่องและอยู่ใน `.gitignore`
- **มอบหมายงานใน Office:** Claude ใช้ `Agent` โดยตั้ง `subagent_type` ตาม `name:` ใน frontmatter ของ `.claude/agents/*.md` ส่วนอั่งเปาบน Codex ใช้ native `spawn_agent` และ `wait_agent` ตั้ง `task_name` และ `agent_type` เป็น role ID ใน roster (หรือส่ง `model` กับ `reasoning_effort` ของหมวดอื่นตามตารางโมเดล) และขึ้นต้น message ด้วยชื่องานบรรทัดเดียว (เช่น `Task: …`) แล้วตามด้วย role brief, ownership และ permissions ตามวงจรงานร่วม ส่งงานข้ามค่าย (Claude เรียก Codex หรือกลับกัน) ผ่าน `aw spawn` ดูหัวข้อด้านล่าง อั่งเปาบน Codex ต้องรอผลก่อนจบ turn ตามข้อ “รอผล child” ใน[วงจรงานร่วม](#วงจรงานร่วม)
- **รันขนาน:** `spawn.mjs` ไม่จำกัดจำนวน worker พร้อมกัน (เพดานคือ `limits.maxExecutionsPerTask` ต่อ taskId) งานขนานต้องแบ่งไฟล์ตาม ownership
- **ข้ามค่าย:** `aw ask` และ `scripts/agent_bridge.py` ถูกถอดออกใน 2.0.0 ใช้ `aw spawn --role <id> --engine claude|codex --task-id <taskId> -- <คำสั่ง CLI>` (ตาราง model, ตรวจ subscription login, event และงบ dispatch ต่อ taskId ใน `context/agent-bridge-ledger.jsonl` ชุดเดิม) worker เป็น leaf ดู [runtime adapters](interconnect/runtime-adapters.md) (จบแล้วพิมพ์ `office: done <id> exit=<code> log=<path> [last=<path>]` — Codex parent อ่านผลจากไฟล์นั้นโดยไม่ต้อง spawn ซ้ำ)
- **ส่งต่อ:** ใกล้ชน usage limit หรือจะสลับค่าย รัน `aw handoff continue --to codex|claude --role <role>` เอง role เดิมทำต่อบนอีก CLI จาก handoff, notes และสถานะของ session ก่อนหน้า (ถ้า session นั้นจบแล้ว ตัวใหม่จะสรุปแล้วรอคำสั่ง ไม่ทำงานค้างต่อเอง) ไม่ใช่การมอบหมายงาน จึงไม่นับ dispatch agent ห้ามสั่ง `continue` เอง และระหว่างปิด session จะถูกปฏิเสธเสมอ
- **รูปภาพ:** ใส่ path ของรูป (อยู่ในโฟลเดอร์ workspace) ในคำตอบ ผู้ใช้คลิกดูรูปใน office ได้ · Claude สร้างรูปเองไม่ได้ ให้ผู้ใช้ขอจาก session ของ Codex (เครื่องมือสร้างรูปในตัว) รูปที่ Codex สร้างจะแสดงใน office รายละเอียดใน [runtime adapters](interconnect/runtime-adapters.md)
- **ค่าใช้จ่าย:** office และ `aw spawn` ตัด `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` กับตัวแปร API อื่นออกจาก environment ทุกครั้ง และตรวจก่อนเริ่ม worker ทุกครั้งว่า CLI ล็อกอินด้วย subscription (`claude auth status` / `codex login status`) ถ้าล็อกอินด้วย API key หรือยังไม่ล็อกอินจะปฏิเสธและไม่เริ่มงาน HTTP ของ office เป็นท่อภายในเครื่อง (127.0.0.1) ไม่ใช่ model API
- **ข้อมูลดิบในเครื่อง:** `.office/logs/` เก็บ output ดิบของ worker และ `context/agent-bridge-ledger.jsonl` เก็บ ledger งบ dispatch (ชื่อไฟล์เดิมจาก 1.x เพื่อไม่ให้นับใหม่) ทั้งหมดอยู่ใน `.gitignore` (`aw init`/`upgrade`/`handoff`/office เพิ่มให้) ห้าม commit หรือแชร์ โฟลเดอร์ `context/agent-bridge-runs/` และ `-packets/` จาก 1.x ไม่ถูกใช้แล้ว ลบทิ้งได้เมื่อไม่ต้องการ
- `aw handoff` (ไม่มี option) **แค่เขียน** `.office/context/handoff.md` ไม่เปิดอะไรต่อ ใช้ได้แม้ไม่ได้ติดตั้ง office และเพิ่ม path ข้อมูล runtime ใน `.gitignore` ให้ ขั้นปิด session ใช้แบบนี้เท่านั้น
- **Windows:** ใน PowerShell คำสั่ง `bash …` อาจเปิด WSL แทน Git Bash ให้ใช้คำสั่ง `node …`, `python …` หรือ `aw …` ตรง ๆ แทนการห่อด้วย `bash`

## Session start และ session end

เริ่ม session: แนะนำตัวอั่งเปาและทีมจาก `persona/` จริง โหลด shared rules, memory, PROJECT และ log/state ตามขั้นเริ่มใช้งาน (log ผ่าน `brief --open` และ `audit` ไม่ใช่ `latest` ทั้งไฟล์) ตรวจว่า project root ที่จะทำงานมีค่า model และ effort ตามหัวข้อโครงการด้านบนหรือยัง ถ้ายังให้รายงานว่าเป็นข้อตกลง ไม่ใช่ค่าที่ runtime บังคับ สรุปงานค้างโดยแยกสถานะเก่าและที่ยังไม่ยืนยัน ไม่อ้างว่า QA ตรวจ session แล้วหากไม่ได้ตรวจ

เมื่อผู้ใช้สั่ง `session end`, `จบ session`, `end session` หรือเรียก skill: ใช้ `task_log.py touched --since-session-start` เลือกงานที่ถูกแตะใน session นี้ (ไม่อ่าน `latest` ทั้งไฟล์) แล้วบันทึก `session_end` เฉพาะงานเหล่านั้น บันทึกงานที่ผ่าน gate แล้วเป็น completed งานค้างใส่ lastAction และ blockers; บันทึกการตัดสินใจใน memory; ปรับ persona, coordination, skill หรือ shared rules เฉพาะ lesson ที่มีหลักฐาน ไม่ commit หรือ push template จากการปิด session โดยอัตโนมัติ หากเขียนไฟล์ไม่ได้ให้คืนชุดข้อความอัปเดตและ handoff พร้อมบอกว่ายังไม่ได้บันทึกลง repo

## Output และ gate ก่อนรายงาน

ทุกผู้รับงานคืนสรุปอ่านรู้เรื่องและ JSON สุดท้าย:

```json
{
  "agent": "phayu",
  "taskId": "PROJ-XXX",
  "status": "completed",
  "filesChanged": [],
  "summary": "ผลจริงที่ทำได้",
  "validation": [{"check": "check name", "result": "passed|failed|not_run", "evidence": "ผลหรือเหตุผล"}],
  "qaApproved": false,
  "nextSteps": ["ส่งให้ใต้ฝุ่นตรวจอิสระ"]
}
```

`completed` ของ worker หมายถึงงานย่อยเสร็จ ไม่ใช่ทั้งโครงการผ่าน QA ต้องได้ output ของทุก agent, artifact ตรง requirement, ไม่มี blocking จากใต้ฝุ่น และ lint, type หรือ test ที่ใช้กับงานนั้นผ่านก่อนปิดงาน งานเอกสารล้วนตรวจ diff, preservation, links และ JSON โดยไม่สร้าง unit tests ที่ลอกข้อความ โครงการที่ประกาศ gate เพิ่มไว้ในกฎเฉพาะโครงการ ต้องผ่าน gate นั้นด้วย

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
