# นโยบายโมเดลและงบงาน

เป้าหมายคือคุณภาพงานผ่านเกณฑ์เดิม โดยลดการคิดซ้ำและการเปิดทีมเกินจำเป็น นโยบายนี้แทนพฤติกรรมเดิมที่ให้ agent ลูก inherit โมเดลและ reasoning ของตัวหลักโดยอัตโนมัติ

แพ็กเกจมาพร้อม **ตารางโมเดลตั้งต้น** ใน [policy JSON](model-budget-policy.json) (`taskModels` และ `roleDefaults`) ทุกงานและทุก agent ที่อั่งเปาเปิดใช้ model และ effort จากตารางนี้ตามหมวดงาน เพื่อไม่ใช้โมเดลแพงเกินจำเป็น ผู้ใช้เปลี่ยนค่าได้ทุกเมื่อใน `model-budget-policy.local.json` แล้วรัน `aw models --sync` ไม่แก้กติกากลางให้เอียงเข้าหาบัญชีใดบัญชีหนึ่ง และบันทึกเหตุผลเมื่อเปลี่ยน

## ตารางโมเดลตั้งต้น

| หมวดงาน (`category`) | ใช้กับ | ค่าเริ่มต้นของ | Claude model / effort | Codex model / effort | งบ |
|---|---|---|---|---|---|
| `orchestration` | session ของผู้ควบคุม: routing, สังเคราะห์ผล, ตัดสิน gate | อั่งเปา | `sonnet` / `medium` | `gpt-6.2-sol` / `medium` | economy |
| `routine` | งาน mechanical ที่มอบหมายออกไป: สถานะ, ค้นเฉพาะจุด, จัดรูปแบบ, ตรวจแบบ deterministic | — (ต้องระบุเอง) | `haiku` / `low` | `gpt-6-luna` / `low` | economy |
| `research` | research และสังเคราะห์แหล่งข้อมูล | โบนัส | `sonnet` / `low` | `gpt-6-luna` / `medium` | economy |
| `implementation` | feature และแก้บั๊กทั่วไป | พายุ, role อื่นที่ไม่มีในตาราง | `sonnet` / `medium` | `gpt-6.2-sol` / `medium` | economy |
| `review` | ตรวจอิสระและ QA | ใต้ฝุ่น | `sonnet` / `medium` | `gpt-6.2-sol` / `medium` | economy |
| `design` | UX/UI, accessibility, ตรวจงาน visual | ติ่มซำ | `sonnet` / `medium` | `gpt-6.1-terra` / `medium` | economy |
| `architecture` | ตัดสินใจข้ามระบบ, การเปลี่ยนที่เสี่ยงสูง | — (ต้องระบุเอง) | `opus` / `medium` | `gpt-6.2-astra` / `medium` | premium |
| `prose` | ร่างและแก้งานเขียนไทยหรืออังกฤษ | — | `sonnet` / `medium` | `gpt-6.1-terra` / `medium` | economy |

ตารางนี้คือค่าที่แพ็กเกจส่งมา (10 ธ.ค. 2026) ค่าที่ workspace ใช้จริงดูด้วย `aw models` ชื่อหรือ alias ของโมเดลไม่ได้ยืนยันว่าบัญชีมีสิทธิ์ใช้ ให้ตรวจกับ CLI ที่ติดตั้งจริง

กติกาของตาราง:

1. **ทุกงานมีหมวด** อั่งเปาเลือก `category` ก่อน dispatch ถ้าไม่ระบุ ระบบใช้หมวดตั้งต้นของ role (`roleDefaults`) และ role ที่ไม่มีในตารางใช้ `defaultCategory` หมวดที่ระบุชัดมาก่อนค่าของ role เสมอ หมวดที่ไม่มีในตารางถูกปฏิเสธ
2. **อั่งเปาส่ง model จากตารางทุกครั้งที่เปิด agent** ไม่ปล่อยให้ inherit จากตัวหลัก:
   - Claude Agent tool: ตั้ง `subagent_type` ตาม role และใส่ `model` ของหมวดเสมอ frontmatter ของ `.claude/agents/*.md` มี `model` และ `effort` ของหมวดตั้งต้นอยู่แล้ว ถ้าหมวดที่ต้องการมี effort ต่างจาก frontmatter ให้เปิดผ่าน `spawn.mjs` แทน
   - `office/bin/spawn.mjs` (`aw spawn`): ใส่ `--category` เมื่อไม่ใช่หมวดตั้งต้น wrapper เติม `--model`/`--effort` (Claude) หรือ `-m`/`model_reasoning_effort` (Codex) ให้เองเมื่อคำสั่งยังไม่มี และปฏิเสธ (exit 6) เมื่อคำสั่งตั้งโมเดลอื่น (ทุกรูปแบบ เช่น `-mX`, `-cmodel=X`, `--config=model=X`), ตั้ง model/effort ซ้ำมากกว่าหนึ่งครั้ง, ใช้ `--fallback-model` หรือ Codex profile (`-p`, `--profile`, `-c profile=…`) และปฏิเสธเมื่อ policy อ่านไม่ได้หรือไม่มีตาราง (fail closed) `env claude …`, `npx codex …` และ `codex.cmd` ถูกตรวจเหมือนเรียกตรง ส่วน launcher script อื่นได้แค่ env และคำเตือน
   - `aw ask` และ `scripts/agent_bridge.py`: ใส่ `--category` bridge เลือก model และ effort จากตารางเอง `--profile economy|premium` ยังใช้ได้ในฐานะชื่อเดิม (premium = `profileCategories.premium`)
   - Codex `spawn_agent`: ตั้ง `agent_type` เป็น role ID ซึ่ง `.codex/agents/<role>.toml` ล็อก model ตามหมวดตั้งต้นไว้ ถ้าใช้หมวดอื่นให้ไม่ใส่ `agent_type` แล้วส่ง `model` กับ `reasoning_effort` ของหมวดนั้นพร้อม `fork_turns: "none"`
3. **model ที่ผู้ใช้กำหนดเฉพาะงานชนะตาราง แต่ต้องบันทึกและนับงบ** ส่งเป็น `--model`/`--effort` พร้อม `--model-reason` (bridge, `aw ask`) หรือ `--model-override "<เหตุผล>"` (spawn) ledger บันทึก `modelSource: override` พร้อมค่าตารางเดิม โมเดลที่ไม่อยู่ในแถว economy ของค่ายนั้น หรือ effort ที่สูงกว่าแถว (เช่น `xhigh`, `max`, `ultra`) นับเป็น premium
4. **หมวด premium ต้องมีเหตุผลและนับเพดาน premium** (`premiumReason` ใน packet หรือ `--premium-reason` ของ spawn) และนับรวมใน `limits.maxPremiumExecutionsPerTask`
5. **ไม่ยกระดับหรือ fallback อัตโนมัติ** โมเดลไม่พร้อมหรือติด limit ให้หยุดและรายงาน ไม่สลับไปโมเดลอื่นเอง ไม่ใส่ `--fallback-model`
6. ห้ามตั้ง `CLAUDE_CODE_SUBAGENT_MODEL` ใน environment หรือ settings เพราะ Claude Code ให้ค่านี้ชนะทั้ง frontmatter และ `model` ของ Agent tool ทำให้ตารางไม่มีผล

## ข้อบังคับ

1. มี orchestrator หนึ่งตัว เปิด worker ได้ครั้งละหนึ่งตัว รวมทั้ง native และ CLI ข้ามค่าย เว้นแต่ workspace ตั้ง `limits.maxConcurrentCliWorkflows` ไว้ใน `model-budget-policy.local.json` ซึ่งถือเป็นข้อยกเว้นงบที่บันทึกล่วงหน้า (การติดตั้ง Virtual Office ตั้งเป็น 3) ลูกเป็น leaf: ห้าม spawn หรือเรียก CLI ต่อ ให้ส่งงานที่ต้องการกลับผู้ควบคุม
2. เลือกโมเดลจาก [ตาราง](#ตารางโมเดลตั้งต้น) ตามหมวดงาน งานทั่วไปอยู่หมวดระดับกลาง งานค้นเฉพาะจุดหรือจัดข้อมูลใช้ `routine` หรือเครื่องมือปกติเมื่อเหมาะสม ห้ามใช้โมเดล premium เพื่ออ่าน log, ย้ายไฟล์, นับคำ, ตรวจ JSON หรือสรุปสถานะ
3. งานระดับ premium เลือกโมเดล premium เพียงตัวเดียวต่อ work package พร้อมเหตุผลก่อนเรียก เริ่มที่ reasoning ระดับกลาง ระดับสูงใช้เมื่อมีปัญหายากที่ระบุได้ ห้ามตั้งระดับสูงสุดเป็นค่าเริ่มต้นของทีม
4. native worker ต้องระบุ model และ reasoning effort จากตารางชัดเจน ใช้บริบทใหม่เมื่อ runtime รองรับ ไม่ส่งประวัติทั้งหมด
5. งบตั้งต้นหนึ่ง work package: ผู้ทำหนึ่งครั้ง แล้ว QA หนึ่งครั้ง แล้วแก้ตาม finding หนึ่งครั้ง แล้วตรวจเฉพาะสิ่งที่แก้อีกหนึ่งครั้ง รวมไม่เกินสี่ dispatch; premium ไม่เกินหนึ่งครั้ง การส่ง follow-up ให้ agent ทำงานอีกรอบนับหนึ่ง dispatch ส่วนข้อความสั้นที่ให้ข้อมูลระหว่างงานเดิมไม่นับเพิ่ม งบหมดให้รักษา artifact และรายงานสิ่งที่เหลือ ห้ามเปลี่ยน task ID เพื่อเริ่มงบใหม่ให้โจทย์เดิม
6. เพิ่มงบได้เมื่อมี scope ใหม่หรือมีหลักฐานว่าคุณภาพยังไม่พอ: ผู้ควบคุมบันทึกเหตุผล ขอบเขต และเพดานใหม่ก่อนเรียก ภายในงานที่ผู้ใช้อนุญาตแล้วไม่ต้องขออนุมัติพิธีการซ้ำ ห้าม retry หรือ fallback อัตโนมัติหลังติด limit หรือโมเดลไม่พร้อม
7. โหลด core rules ครั้งเดียวใน session ของผู้ควบคุม; ลูกได้รับสัญญางานย่อพร้อมข้อบังคับที่เกี่ยวข้อง source และ version, ownership และเกณฑ์จบ ไม่ inject WORKFLOW, persona ยาว หรือ memory ทั้งชุดซ้ำทุก agent หากหลักฐานไม่พอให้ระบุไฟล์และช่วงที่ต้องอ่านเพิ่ม ห้ามเดา อ่าน task log ทั้งไฟล์ด้วย parser แล้วส่งเฉพาะสถานะล่าสุดและงานค้างเข้า context ไม่ dump ประวัติทั้งหมดให้โมเดลอ่านใหม่
8. ข้อความสั่งงานรวมไม่เกิน 24,000 ตัวอักษร เอกสารต้นฉบับส่งเป็น path พร้อม version และอ่านตาม scope; นี่เป็นเพดาน prompt ที่ bridge รับ ไม่ใช่เพดาน token จริงที่รวม tools และ reasoning รายงานคืนเฉพาะข้อค้นพบ ไฟล์ และผลตรวจ ไม่คัดลอกต้นฉบับกลับทั้งไฟล์
9. QA อิสระยังจำเป็นสำหรับงานที่มี gate ผู้เขียนตรวจงานตัวเองไม่ใช่ QA ผ่าน งาน deterministic ใช้สคริปต์ตรวจ ไม่เปิดทีมทั้งชุดสำหรับการแก้เล็ก
10. ชื่อโมเดลและสิทธิ์ต้องใช้ได้จริงใน runtime ห้ามแก้ปัญหาโควตาด้วยการเปิด billing เพิ่ม ซื้อเครดิต หรือสลับบัญชีเอง ไม่อ้างว่าแพ็กเกจรายเดือนมี hard token cap ที่สคริปต์ควบคุมได้

## เลือก premium เมื่อใด

| งาน | ทางเลือกตั้งต้น | เกณฑ์ใช้ premium |
|---|---|---|
| ประสานงาน ค้นไฟล์ ตรวจรูปแบบ | เครื่องมือปกติหรือโมเดลระดับกลาง | ไม่ใช้ premium |
| โค้ด แก้บั๊ก ตรวจ diff ทั่วไป | โมเดลระดับกลาง reasoning กลาง | ใช้เมื่อมีปัญหาข้ามระบบหรือความเสี่ยงที่โมเดลทั่วไปแก้ไม่สำเร็จจากหลักฐานจริง |
| งานเขียนหรือปรับสำนวนที่ต้องการคุณภาพภาษาสูง | ผู้ทำเดิมที่ผ่านการยอมรับแล้ว | ใช้ได้เมื่อคุณภาพภาษายังไม่ผ่านจริง เป็นการจัดงาน ไม่ใช่ผล benchmark |
| ออกแบบสถาปัตยกรรมหรือวิเคราะห์ความสัมพันธ์หลายส่วน | สรุปบริบทเฉพาะส่วนก่อน | ใช้เมื่อโจทย์เชื่อมหลายระบบ ห้ามให้สองค่ายทำโจทย์เดียวกันเพื่อเทียบโดยอัตโนมัติ |
| ตรวจงานทั่วไป | reviewer แยก โมเดลระดับกลาง | ใช้เมื่อคุณภาพการตรวจยังมีปัญหาชัดเจน |

งานที่มี concurrency, process cleanup, permission หรือหลาย failure state เชื่อมกัน ให้พิจารณาโมเดลที่แข็งกว่าตั้งแต่รอบ implement แรกตามความเสี่ยง ไม่จำเป็นต้องทดลองโมเดลเล็กกับทั้งโจทย์ก่อน ค่าโมเดลต่ำแต่ต้องแก้หลายรอบไม่ถือว่าคุ้มกว่า รักษาผู้ทำเดิมในงานที่กำลังทำอยู่ ไม่เปลี่ยนคุณภาพหรือสไตล์กลางงานเพียงเพราะโมเดลถูกกว่า

## ค่าใน policy JSON

`model-budget-policy.json` เป็นค่าที่ bridge และ `spawn.mjs` บังคับจริง (resolver เดียวกันสองภาษา: `scripts/model_table.py` และ `office/lib/models.mjs`):

- `taskModels.<category>` กำหนด `budgetProfile` (`economy` หรือ `premium`) และ `claude`/`codex` แต่ละค่ายมี `model` กับ `reasoningEffort`
- `roleDefaults.<role>` คือหมวดตั้งต้นของ role, `defaultCategory` ใช้กับ role ที่ไม่มีในรายการ และ `profileCategories` แปลง `--profile` แบบเดิมเป็นหมวด
- ตรวจค่าที่ resolve แล้วด้วย `aw models` หรือ `python3 scripts/model_table.py --role <role> --engine claude|codex [--category <c>]`
- `limits` กำหนด `maxExecutionsPerTask`, `maxPremiumExecutionsPerTask`, `maxPromptCharacters`, `timeoutSeconds` และ `maxConcurrentCliWorkflows`
- **แก้โมเดลที่ `model-budget-policy.local.json` เท่านั้น** `aw upgrade` เขียนทับ `.claude/agents/*`, `.codex/config.toml` และ `.codex/agents/*` ด้วยค่าของแพ็กเกจ (เก็บ backup ไว้ใน `.upgrade-backup-*`) แล้ว sync จากตารางใหม่ ค่าที่แก้ด้วยมือในไฟล์เหล่านั้นจึงหายเมื่ออัปเกรด ส่วน `model-budget-policy.local.json` อยู่รอดเสมอ
- กติกา merge: object ซ้อนกัน merge ทีละ key, ค่า array แทนที่ทั้งก้อน, ค่า `null` เขียนทับค่าเดิม (`{"taskModels": null}` ทำให้ไม่มีตาราง แล้ว `spawn.mjs` จะปฏิเสธทุกงาน) key ที่ขึ้นต้นด้วย `_` เป็น comment
- การแก้แถว economy ให้ใช้โมเดลที่แพงขึ้นใน local file ยังนับเป็น economy เพราะเป็นการเลือกของผู้ใช้ที่บันทึกไว้แล้ว ส่วน override เฉพาะงาน (`--model`/`--effort`) ที่ใช้โมเดลนอกแถว economy หรือ effort สูงกว่าแถว นับเป็น premium
- `model-budget-policy.local.json` (ไม่บังคับ) อยู่ข้างไฟล์นี้ bridge และ `spawn.mjs` merge ค่าทับ policy กลางแบบลึก ใช้ปรับ `limits` หรือแถวใดแถวหนึ่งของ `taskModels` เช่น `{"taskModels": {"research": {"claude": {"model": "haiku"}}}}` โดยไม่แก้ไฟล์กลาง แล้วรัน `aw models --sync` ให้ `.claude/agents/*.md`, `.codex/agents/*.toml` และ `.codex/config.toml` ตามค่าใหม่ `aw upgrade` ไม่แตะไฟล์นี้และ sync ให้หลังอัปเกรด `profiles` ในไฟล์นี้ไม่ถูกอ่านแล้วตั้งแต่ 1.10.0 (มีคำเตือน)
- `allowedModelPrefixes` เป็นตัวเลือก ใส่รายชื่อหรือ prefix ของโมเดลที่ยอมรับต่อ provider เมื่อทีมต้องการล็อกขั้นต่ำหรือกันการ fallback ลงรุ่นที่ถูกกว่า ถ้าไม่ใส่หรือปล่อยว่าง bridge จะยอมรับชื่อโมเดลใดก็ได้ที่ไม่ว่าง

## การใช้สอง CLI

Codex ที่เป็นผู้ควบคุมเรียก Claude CLI ได้ และ Claude ที่เป็นผู้ควบคุมเรียก Codex CLI ได้ ผ่าน `scripts/agent_bridge.py` ตาม [runtime adapters](runtime-adapters.md) ผู้รับทำงานครั้งเดียวแล้วคืนผล ไม่เรียกกลับผู้ส่ง

ข้อจำกัดจริง: lock, depth และ ledger ควบคุมเฉพาะการเรียกผ่าน bridge; native หรือ shell ที่เรียก CLI ตรงอยู่นอก lock จึงต้องทำตามนโยบายเดียวกันด้วยความร่วมมือ timeout ช่วยหยุดงาน runaway แต่ไม่รับประกันว่าคืนโควตา และไม่ได้วัด token ทั้งหมดของผู้ให้บริการ

## ประเมินผลหลังใช้งาน

ในสาม work package ถัดไป บันทึกเฉพาะ model และ effort, dispatch จริง, รอบแก้, ผลที่รับหรือปฏิเสธ และ usage ที่ runtime เปิดเผย ถ้าคุณภาพไม่ผ่านให้ปรับโจทย์หรือโมเดลเฉพาะบทบาทนั้น ไม่เพิ่มทั้งทีมตามกัน ไม่ตั้งเป้าลด token เป็นเปอร์เซ็นต์ก่อนมี baseline และไม่ส่งงานไปสองค่ายเพื่อเก็บ benchmark โดยไม่มีโจทย์เปรียบเทียบจริง

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
