# Runtime adapters: Claude Code, Codex และ chat

ผู้ควบคุมใช้ [WORKFLOW.md](../WORKFLOW.md) กับ [นโยบายโมเดลและงบ](model-budget-policy.md) ลูกใช้ [worker contract](worker-contract.md) พร้อม brief ที่ส่งไป วิธีเรียกเครื่องมือต่างกันได้ แต่ ownership, กฎโครงการ และ QA ใช้ชุดเดียวกัน

## เลือกช่องทาง

| สิ่งที่ runtime มี | วิธีใช้ |
|---|---|
| Native delegation และงานอยู่ค่ายเดิม | ส่ง model และ effort ของหมวดงานจาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น)ทุกครั้ง (Claude Agent `model`; Codex `spawn_agent` `agent_type` = role ID หรือ `model` + `reasoning_effort`) ใช้ fresh context เปิดทีละตัว ห้าม leaf เปิดลูกต่อ |
| Shell พร้อม CLI ที่ติดตั้งและเข้าสู่ระบบแล้ว | ใช้ `aw spawn` ด้านล่างได้จากทั้ง Codex และ Claude |
| Chat หลายหน้าต่าง แต่ไม่มี shell | สร้าง brief ให้ผู้ใช้ส่ง chat ผู้ทำและผู้ตรวจแยกกัน ไม่อ้างว่า spawn CLI แล้ว |
| เฉพาะไฟล์แนบ | คืน draft, patch หรือ report พร้อม source version ให้ผู้ที่มี filesystem นำไปใช้และตรวจ |

Claude โหลด `CLAUDE.md` และ Codex โหลด `AGENTS.md` ตาม project scope สองไฟล์เป็นอิสระต่อกัน ไม่ import หากัน เพราะผู้ใช้ที่เลือกเครื่องมือเดียวจะมีไฟล์เดียวเหลืออยู่ ทั้งสองชี้มาที่ WORKFLOW.md เหมือนกัน ให้ผู้ควบคุมอ่าน WORKFLOW ต่อเอง เพื่อไม่ inject กฎทั้งชุดลง worker ซ้ำ ส่วน sibling repository ไม่ได้ถูกโหลดตามไปเอง ให้ระบุ workflow root และ project root ใน brief

## ข้ามค่ายด้วย `aw spawn`

ตั้งแต่ 2.0.0 ไม่มี cross-CLI bridge (`aw ask`, `scripts/agent_bridge.py`, task packet) แล้ว ใช้ `aw spawn` (`node office/bin/spawn.mjs`) เปิด CLI ปกติของอีกค่ายหนึ่ง ไม่ใช่ API proxy และไม่โอนโควตาข้ามบัญชี Codex ที่เป็น root เรียก Claude ได้ และ Claude ที่เป็น root เรียก Codex ได้ ผู้รับเป็น leaf คืนผลแล้วจบ ไม่เรียกกลับเอง ต้องมี CLI ปลายทางที่ติดตั้งและล็อกอินด้วย subscription แล้วในเครื่องเดียวกัน

```bash
# ผูก taskId ที่อั่งเปาสร้างไว้ใน task log แล้ว (ได้ event assign / agent_result และนับงบ dispatch ต่อ taskId)
aw spawn --role taifoon --engine codex --task "ตรวจ src/auth.ts" --task-id PROJ-12 --category review \
  -- codex -a never exec --sandbox read-only -C <project root> -   # prompt ส่งทาง stdin (เพิ่ม --stdin)
aw spawn --role phayu --engine claude --task "แก้ bug" --task-id PROJ-13 --stdin \
  -- claude -p --tools Read,Glob,Grep,Edit,Write --permission-mode dontAsk
```

`spawn.mjs` เติม model และ effort จาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น)ให้คำสั่ง `claude` / `codex` เอง (`--category` เลือกหมวด หรือใช้หมวดตั้งต้นของ role) ปฏิเสธ model ที่ต่างจากตารางเว้นแต่ใส่ `--model-override "<เหตุผล>"` (นับเป็น premium เมื่อ model ไม่อยู่ในแถว economy) หมวด premium (`architecture`) ต้องมี `--premium-reason` ตัดตัวแปร API key ออกจาก environment และตรวจว่า CLI ล็อกอินด้วย subscription ก่อนเริ่ม ตั้ง `AW_WORKFLOW_HOOK=off` ให้ลูก และ prompt ส่งทาง stdin ไม่ใส่ใน argv

งบ dispatch: ทุก `aw spawn --task-id` เขียน `started` / `finished` ลง `context/agent-bridge-ledger.jsonl` (ชื่อไฟล์เดิมจาก 1.x เพื่อให้จำนวนที่นับไว้ไม่รีเซ็ต) และหยุดที่ `limits.maxExecutionsPerTask` (premium: `maxPremiumExecutionsPerTask`) ต่อ taskId (exit 5) เว้นแต่ใส่ `--over-budget "<เหตุผล>"` ซึ่งบันทึก `over_budget` ลง ledger ปรับเพดานได้ใน `interconnect/model-budget-policy.local.json` ที่ `aw upgrade` ไม่เขียนทับ ค่าเริ่มต้น: ไม่เกินสี่ dispatch และ premium หนึ่งครั้งต่อ task, leaf depth หนึ่ง, ไม่ retry หรือ fallback อัตโนมัติ ชื่อ task เดิมต้องใช้ต่อเมื่องานเดิมยังไม่จบ

exit code 0 ของลูกหมายถึง process จบโดยไม่ error ไม่ใช่งานผ่าน QA ต้องอ่าน artifact และตรวจสถานะงาน แหล่งข้อมูล และเกณฑ์จบจริงก่อนปิด task (ใต้ฝุ่นตัดสิน)

ข้อบังคับนี้คุมเฉพาะ `spawn.mjs` ห้ามผู้ควบคุมเรียก CLI ตรงเพื่อหลบงบ หรือเปิด native พร้อม spawn โดยไม่นับรวม `spawn.mjs` ไม่ใช่ security sandbox; child ที่ยังมี shell ไม่ได้ถูก OS ห้ามรันโปรแกรมอื่นทุกชนิด และ `aw spawn` ไม่ได้จำกัดสิทธิ์ของ CLI แทนคุณ — ใส่ flag สิทธิ์ของ CLI ปลายทางเอง (ดูด้านล่าง)

ขอรูปจาก Codex: Claude สร้างรูปเองไม่ได้ ให้ผู้ใช้ขอรูปจาก session ของ Codex (เครื่องมือสร้างรูปในตัว) · Codex บันทึกรูปไว้นอก workspace (`$CODEX_HOME/generated_images/<thread>/`) — Virtual Office คัดลอกรูปของ thread นั้นมาไว้ที่ `.office/generated/` และแสดงใน office · ใส่ path ของรูป (ในโฟลเดอร์ workspace เท่านั้น) ในคำตอบเพื่อให้ผู้ใช้คลิกดูรูปใน office ได้

## สิทธิ์และขอบเขตการตรวจ

- แยก "ทำอะไร" (write / review) ออกจากสิทธิ์จริงของ runtime: สิทธิ์จริงคือ flag ที่ใส่ให้ CLI ปลายทาง review ต้องอ่านอย่างเดียว write ให้เขียนได้เฉพาะ project root ของงาน
- Codex: read-only ใช้ `-a never exec --sandbox read-only`; write ใช้ `--sandbox workspace-write` (หรือ permissions profile ที่ Virtual Office สร้างให้ session ของมัน) ระบุ `-m` และ `model_reasoning_effort` ชัดเจน (`spawn.mjs` เติมให้) leaf ปิด native delegation ด้วย `-c agents.enabled=false`
- Claude: read-only อนุญาตเฉพาะ `--tools Read,Glob,Grep`; write เพิ่ม `Edit,Write` แต่ `--allowedTools` ควรจำกัดแค่ใต้ project root (`Edit(//<projectRoot>/**)`, `Write(//<projectRoot>/**)`) และ `--disallowedTools` ห้าม Edit/Write ใน config ที่รันโค้ดได้ (`.claude/`, `.codex/`, `.git/` …) ไม่ให้ `Bash` หรือ `Agent` กับ leaf ใช้ `--permission-mode dontAsk`
- ถ้า CLI sandbox ปฏิเสธแม้แต่ read-only shell ให้ส่ง source หรือ diff พร้อม version ในข้อความแล้วให้ลูกคืน patch หรือ report โดยไม่เรียกเครื่องมือ ผู้ควบคุมนำ patch ไป apply แบบ mechanical ไม่เพิ่มสิทธิ์ reviewer เพื่อแก้ปัญหานี้
- ผู้ควบคุมรัน build และ test ที่อนุญาตแล้วส่งหลักฐานให้ QA ไม่เพิ่ม write หรือ shell เพียงเพื่อให้ reviewer บันทึกรายงานได้
- Filesystem sandbox ไม่ได้รับรองว่า MCP ทุกตัวเป็น read-only ต้องตรวจเครื่องมือที่ส่งต่อจริง และไม่อ้าง sandbox เกินสิ่งที่ runtime ทำได้
- ธงจำกัดค่าใช้จ่ายของ CLI จำกัดเฉพาะ API spend ไม่ใช่โควตาของแพ็กเกจรายเดือน timeout ก็ไม่ใช่ hard token limit ผลงาน usage และ modelActual ต้องยึดข้อมูลที่ CLI รายงานเท่านั้น

## โมเดลและ config ที่มีผล

ค่าโมเดลที่ทุก dispatch ใช้มาจาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น) ไฟล์ของ runtime ตามตารางนี้ผ่าน `aw models --sync`: `.claude/agents/*.md` (frontmatter `model` และ `effort`), `.codex/agents/<role>.toml` (role ของ Codex ที่ล็อก `model` และ `model_reasoning_effort`; Codex โหลดเฉพาะเมื่อ project ได้รับ trust) และ `.codex/config.toml` (ค่าของ session อั่งเปาที่ root และ `default_subagent_*`) ค่าโมเดลหลักของ Codex อยู่ `.codex/config.toml` และของ Claude อยู่ `.claude/settings.json` ทั้งสองมีผลเฉพาะ session ที่เปิดที่ root ซึ่งมีไฟล์นั้น ห้ามตั้ง `CLAUDE_CODE_SUBAGENT_MODEL` เพราะชนะทั้ง frontmatter และ `model` ของ Agent tool ค่าที่ผู้ใช้ตั้งผ่านหน้าจอ, CLI flag หรือ environment อาจมี precedence ต่างกัน ต้องบันทึก requested กับ actual แยกกันเสมอ ถ้า custom agent ของ runtime pin โมเดลไว้ ค่านั้นมี precedence สูงกว่า routing จึงต้องตรวจไฟล์ agent ด้วย

Config ใน workflow directory ไม่ได้อ้างว่ามีผลกับ project repo อื่นหรือแท็บที่เปิดค้างไว้ ถ้าต้องการให้มีผลที่ project root อื่น ให้คัดลอกจาก `templates/project-runtime/` ไปวางที่ root นั้นแล้วรวมกับค่าที่มีอยู่เดิม ไม่เขียนทับ และไม่แก้ config ของผู้ใช้โดยไม่ได้รับอนุญาต หลังเปิด session ใหม่ให้ตรวจ model และ effort ใน UI; `spawn.mjs` ระบุ model และ effort ต่อคำสั่งจากตารางอยู่แล้วจึงไม่ต้องอาศัยการ inherit จากแท็บหลัก

ก่อนเชื่อว่าโมเดลหรือธงใดใช้ได้ ให้ตรวจกับ CLI ที่ติดตั้งจริงในเครื่อง เอกสารรุ่นหนึ่งไม่ยืนยันสิทธิ์ของอีกบัญชีหนึ่ง และ help ของ CLI ไม่ยืนยันว่า config หรือสิทธิ์โมเดลถูกต้อง

## การประเมินแบบไม่รู้เบื้องหลัง

งานที่ต้องให้ความเห็นโดยไม่รู้ประวัติการออกแบบ ต้องอยู่ในบริบทที่ไม่รับประวัติ, project sources หรือ memory ของทีมที่ทำงานนั้นมา CLI ที่ cwd อยู่ใน project อาจโหลด project instructions อัตโนมัติ จึง **ไม่ใช้ `aw spawn` ปกติรับรองการประเมินแบบปิดตา** ให้ใช้ native fresh context หรือ chat ที่พิสูจน์ได้ว่าไม่มีข้อมูลเฉลย หากยืนยันไม่ได้ให้ระบุว่าเป็นการประเมินที่มีข้อมูลเบื้องหลัง ไม่ลดเกณฑ์นี้เพื่อประหยัด

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
