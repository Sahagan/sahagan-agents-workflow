# Runtime adapters: Claude Code, Codex และ chat

ผู้ควบคุมใช้ [WORKFLOW.md](../WORKFLOW.md) กับ [นโยบายโมเดลและงบ](model-budget-policy.md) ลูกใช้ [worker contract](worker-contract.md) พร้อม task packet วิธีเรียกเครื่องมือต่างกันได้ แต่ ownership, กฎโครงการ และ QA ใช้ชุดเดียวกัน

## เลือกช่องทาง

| สิ่งที่ runtime มี | วิธีใช้ |
|---|---|
| Native delegation และงานอยู่ค่ายเดิม | ส่ง model และ effort ของหมวดงานจาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น)ทุกครั้ง (Claude Agent `model`; Codex `spawn_agent` `agent_type` = role ID หรือ `model` + `reasoning_effort`) ใช้ fresh context เปิดทีละตัว ห้าม leaf เปิดลูกต่อ |
| Shell พร้อม CLI ที่ติดตั้งและเข้าสู่ระบบแล้ว | ใช้ bridge ด้านล่างได้จากทั้ง Codex และ Claude |
| Chat หลายหน้าต่าง แต่ไม่มี shell | สร้าง packet ให้ผู้ใช้ส่ง chat ผู้ทำและผู้ตรวจแยกกัน ไม่อ้างว่า spawn CLI แล้ว |
| เฉพาะไฟล์แนบ | คืน draft, patch หรือ report พร้อม source version ให้ผู้ที่มี filesystem นำไปใช้และตรวจ |

Claude โหลด `CLAUDE.md` และ Codex โหลด `AGENTS.md` ตาม project scope สองไฟล์เป็นอิสระต่อกัน ไม่ import หากัน เพราะผู้ใช้ที่เลือกเครื่องมือเดียวจะมีไฟล์เดียวเหลืออยู่ ทั้งสองชี้มาที่ WORKFLOW.md เหมือนกัน ให้ผู้ควบคุมอ่าน WORKFLOW ต่อเอง เพื่อไม่ inject กฎทั้งชุดลง worker ซ้ำ ส่วน sibling repository ไม่ได้ถูกโหลดตามไปเอง ให้ระบุ workflow root และ project root ใน packet

## Bridge สองทิศทาง

`scripts/agent_bridge.py` เรียก CLI ปกติของอีกค่ายหนึ่ง ไม่ใช่ API proxy และไม่โอนโควตาข้ามบัญชี Codex ที่เป็น root เรียก Claude ได้ และ Claude ที่เป็น root เรียก Codex ได้ ผู้รับเป็น leaf คืนผลแล้วจบ ไม่เรียกกลับเอง ต้องมี Python 3.9 ขึ้นไป และ CLI ปลายทางที่ติดตั้งและล็อกอินแล้วในเครื่องเดียวกัน

1. คัดลอก [task template](../context/agent-task.template.json) เป็นไฟล์ของงาน เติม projectRoot แบบ absolute, role, โจทย์, ownership, sources พร้อม version, constraints, acceptance criteria และข้อมูล billing ตามจริง
2. รัน dry-run เพื่อตรวจ prompt size, หมวดงาน, model/effort ที่ได้จากตาราง และ argv โดยไม่เรียกโมเดล
3. เมื่อข้อมูลครบ ใช้คำสั่งเดิมเพิ่ม `--execute` ภายใต้ authorization ของงานเดิม

```bash
# dry-run ก่อนเสมอ (ไม่ใส่ --category = หมวดตั้งต้นของ role ใน packet)
python scripts/agent_bridge.py --provider claude --packet context/task-PROJ-XXX.json
python scripts/agent_bridge.py --provider codex  --category review --packet context/task-PROJ-XXX.json

# เมื่อ packet ถูกต้องแล้วจึงสั่งจริง
python scripts/agent_bridge.py --provider claude --packet context/task-PROJ-XXX.json --execute
```

ถ้า shell อยู่ project repo ให้ใช้ absolute path ของ script และ packet แทน ไม่เปลี่ยน projectRoot เป็น workflow root โดยพลการ bridge เลือก model และ effort จาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น)ตาม `--category` หรือหมวดตั้งต้นของ role หมวด premium (`architecture`) หรือ `--profile premium` แบบเดิมต้องมีเหตุผล premium และยืนยัน billing basis ใน packet ก่อน execute โมเดลเฉพาะงานใช้ `--model`/`--effort` พร้อม `--model-reason` เท่านั้น ledger บันทึก `category`, `model`, `reasoningEffort` และ `modelSource` ค่าโมเดลอยู่ใน [policy JSON](model-budget-policy.json); ชื่อหรือ alias ของโมเดลไม่ได้ยืนยันว่าสิทธิ์ของบัญชีใช้ได้จริง

`status: process_succeeded` ของ bridge หมายถึง process คืนผลโดยไม่รายงาน runtime error โดยมี `taskStatus: unverified` และ `qaApproved: false` ไม่ใช่งานผ่าน QA ต้องอ่าน artifact และตรวจสถานะงาน แหล่งข้อมูล และเกณฑ์จบจริงก่อนปิด task

ผลลัพธ์และหลักฐานแต่ละ dispatch อยู่ใต้ `context/agent-bridge-runs/`; ledger อยู่ `context/agent-bridge-ledger.jsonl` ถ้า timeout แล้วยังยืนยันการหยุด process ไม่ได้ ให้คง lock และตรวจ PID ก่อนเริ่มต่อ ห้ามลบ lock เพื่อข้าม worker ที่ยังทำงาน

`python scripts/agent_bridge.py --lock-status` อ่านสถานะ lock ได้โดยไม่จับและไม่ปล่อย ใช้ก่อนสงสัยว่ามี worker ค้าง bridge ปล่อย lock ให้เองเฉพาะกรณีเจ้าของ PID ตายแล้วจริง และบันทึก `stale_lock_released` ลง ledger ทุกครั้ง ส่วน lock ที่อ่านไม่ออกหรือไม่มี PID ที่ใช้ได้ จะถูกปฏิเสธเหมือนเดิม PID ที่ระบบเอาไปใช้ซ้ำจะถูกนับว่ายังมีชีวิต ซึ่งเป็นทิศทางที่ปลอดภัยกว่า

การเรียกที่เปิด process ไม่สำเร็จเลยจะถูกบันทึกเป็น `voided` และไม่กินโควตา dispatch ส่วน timeout, interrupt, cleanup ไม่สำเร็จ และ exit code ที่ไม่ใช่ศูนย์ ยังนับเต็มตามเดิม เมื่อเก็บ artifact ไม่ได้ รายงานจะพก `stdoutInline` และ `stderrInline` มาด้วยเพื่อไม่ให้ผลงานหาย ถ้า ledger มีบรรทัดเสีย bridge จะหยุดพร้อมบอกเลขบรรทัด ต้องซ่อมบรรทัดนั้นก่อน ไม่ข้ามเงียบ ๆ เพราะการนับงบจะต่ำกว่าจริง

`aw ask --to <role>[@claude|@codex] --task "…"` เป็นหน้าบ้านบาง ๆ ของ bridge ตัวเดียวกัน: สร้าง packet ที่ผ่าน validation (role จาก persona, `accessMode` ตาม role โดยใต้ฝุ่นเป็น `readonly` เสมอ, `billingBasis: subscription`) เก็บไว้ที่ `context/agent-bridge-packets/` แล้วเรียก `agent_bridge.py --execute` และพิมพ์คำตอบของ worker `--no-wait` คืนทันที `aw ask --check <taskId>` และ `aw ask --list` อ่านผลจาก ledger ห้ามสร้างช่องทาง dispatch อื่นคู่ขนาน Virtual Office (ถ้าติดตั้ง) อ่าน ledger, lock และ `agent-bridge-runs/` เพื่อแสดงคำขอ คำตอบ worker ที่กำลังรัน และงบที่เหลือ โดยไม่เขียนไฟล์ของ bridge

แนบรูปให้ worker ได้ด้วย `aw ask --attach <รูป>` (png/jpeg/webp/gif ≤ 10 MB, ไม่เกิน 4 รูป) หรือใส่ใน packet เป็น `attachments: [{"path": "<absolute>", "mime", "bytes"}]` — `aw ask` คัดลอกรูปไปไว้ที่ `context/agent-bridge-packets/attachments/` (gitignored) และ bridge ส่งให้ Codex ด้วย `exec --image <ไฟล์>` ส่วน Claude ได้ `--add-dir <โฟลเดอร์รูป>` และชื่อไฟล์ใน prompt ให้เปิดด้วย Read · รูปอาจมีข้อมูลส่วนบุคคล เก็บในเครื่องเท่านั้น

ขอรูปจาก Codex: Claude สร้างรูปเองไม่ได้ ให้ `aw ask --to timsum@codex --task "Generate an image with your built-in image tool: <สิ่งที่จะวาด>"` (ตั้ง Bash timeout 600000 ms เพราะใช้ 1–3 นาที) · Codex บันทึกรูปไว้นอก workspace (`$CODEX_HOME/generated_images/<thread>/`) — Virtual Office คัดลอกรูปของ thread นั้นมาไว้ที่ `.office/generated/` แสดงใน office (monitor panel) และ `aw ask` พิมพ์ path ใต้ "🖼️ images" · ใส่ path ของรูป (ในโฟลเดอร์ workspace เท่านั้น) ในคำตอบเพื่อให้ผู้ใช้คลิกดูรูปใน office ได้

ค่าเริ่มต้น: active CLI หนึ่งตัวต่อ workflow, leaf depth หนึ่ง, ไม่เกินสี่ dispatch และ premium หนึ่งครั้งต่อ task, prompt ไม่เกิน 24,000 ตัวอักษร, timeout 1800 วินาที (30 นาที; ปรับได้ที่ `limits.timeoutSeconds` ใน `interconnect/model-budget-policy.local.json`), ไม่ retry หรือ fallback อัตโนมัติ Bridge เก็บจำนวนครั้งและหลักฐานผลลัพธ์เพื่อไม่ให้เริ่มงบใหม่เมื่อสลับค่าย ชื่อ task เดิมต้องใช้ต่อเมื่องานเดิมยังไม่จบ

ค่าที่ต้องการต่างจากค่าเริ่มต้นให้ใส่ใน `interconnect/model-budget-policy.local.json` ซึ่ง bridge merge ทับ policy กลาง และ `aw upgrade` ไม่เขียนทับ ใช้ได้ทั้งเพดาน dispatch และ premium ต่อ task และ `limits.maxConcurrentCliWorkflows` (1–8) เมื่อมากกว่าหนึ่ง bridge ใช้ lock เป็นช่อง `agent-bridge.lock`, `agent-bridge.lock.1`, … และ serialize การนับงบด้วย `agent-bridge-ledger.jsonl.mutex` ชั่วครู่ ledger บันทึก `runId` และ `role` เพิ่มเพื่อจับคู่ started กับ finished ของงานที่รันพร้อมกัน ค่าที่ไม่ใช่จำนวนเต็มบวกถูกปฏิเสธก่อน spawn การ refund และ void ทำงานเหมือนเดิม

ข้อบังคับนี้คุมเฉพาะ bridge ห้ามผู้ควบคุมเรียก CLI ตรงเพื่อหลบงบ หรือเปิด native พร้อม bridge โดยไม่นับรวม `AGENT_BRIDGE_DELEGATION_DEPTH` เป็นตัวกันการเรียกซ้อนผ่าน bridge ไม่ใช่ security sandbox; child ที่ยังมี shell ไม่ได้ถูก OS ห้ามรันโปรแกรมอื่นทุกชนิด

## สิทธิ์และขอบเขตการตรวจ

- Task packet แยก `workMode` (`write|revise|expand|deterministic|review`) ออกจาก `accessMode` (`readonly|write`) โดย `accessMode` เป็นตัวเดียวที่คุม filesystem และเครื่องมือของ runtime: review ต้อง `readonly`; write, revise และ expand ต้อง `write`; deterministic ใช้ได้ทั้งสองแบบ
- Codex: `accessMode=readonly` ใช้ `-a never exec --sandbox read-only`; `accessMode=write` ใช้ `workspace-write` ผ่าน permissions profile (`-c permissions.office.filesystem={…}` + `-c default_permissions="office"`, ไม่ส่ง `--sandbox` เพราะ flag นี้ override profile — ตรวจกับ codex-cli 0.172.0): เขียนได้แค่ `projectRoot` ส่วน protected paths (`office/`, `scripts/`, `interconnect/`, `.claude/`, `.codex/`, `.agents/`, `.git/` …) เป็น read-only โดยระบุ `-m` และ `model_reasoning_effort` ชัดเจน leaf ปิด native delegation ไม่ใช้ flag รุ่นเก่าที่เลิกรองรับแล้ว
- Claude: `accessMode=readonly` อนุญาตเฉพาะ `Read,Glob,Grep`; `accessMode=write` เพิ่ม `Edit,Write` ใน `--tools` แต่ `--allowedTools` อนุญาตแค่ใต้ `projectRoot` (`Edit(//<projectRoot>/**)`, `Write(//<projectRoot>/**)`) และ `--disallowedTools` ห้าม Edit/Write ใน protected paths เสมอ (deny ชนะ allow) ไม่ให้ `Bash` หรือ `Agent` กับ leaf ใช้ `--permission-mode dontAsk` และ MCP config ว่างแบบ strict · ถ้า packet มี `allowedRoots` (`aw ask` จาก session ของ Virtual Office ใส่ให้) การอ่านจะถูกจำกัดเป็น `Read(//<root>/**)` ของ `projectRoot` + root ที่อ่านได้ (กฎ Read ครอบ Glob/Grep ด้วย) แทน `Read,Glob,Grep` เปล่า
- ถ้า CLI sandbox ปฏิเสธแม้แต่ read-only shell ให้ส่ง source หรือ diff พร้อม version ใน packet แล้วให้ลูกคืน patch หรือ report โดยไม่เรียกเครื่องมือ ผู้ควบคุมนำ patch ไป apply แบบ mechanical ไม่เพิ่มสิทธิ์ reviewer เพื่อแก้ปัญหานี้
- ผู้ควบคุมรัน build และ test ที่อนุญาตแล้วส่งหลักฐานให้ QA ไม่เพิ่ม write หรือ shell เพียงเพื่อให้ reviewer บันทึกรายงานได้
- Filesystem sandbox ไม่ได้รับรองว่า MCP ทุกตัวเป็น read-only ต้องตรวจเครื่องมือที่ส่งต่อจริง และไม่อ้าง sandbox เกินสิ่งที่ runtime ทำได้
- ธงจำกัดค่าใช้จ่ายของ CLI จำกัดเฉพาะ API spend ไม่ใช่โควตาของแพ็กเกจรายเดือน timeout และ prompt cap ก็ไม่ใช่ hard token limit ผลงาน usage และ modelActual ต้องยึดข้อมูลที่ CLI รายงานเท่านั้น

## โมเดลและ config ที่มีผล

ค่าโมเดลที่ทุก dispatch ใช้มาจาก[ตารางโมเดล](model-budget-policy.md#ตารางโมเดลตั้งต้น) ไฟล์ของ runtime ตามตารางนี้ผ่าน `aw models --sync`: `.claude/agents/*.md` (frontmatter `model` และ `effort`), `.codex/agents/<role>.toml` (role ของ Codex ที่ล็อก `model` และ `model_reasoning_effort`; Codex โหลดเฉพาะเมื่อ project ได้รับ trust) และ `.codex/config.toml` (ค่าของ session อั่งเปาที่ root และ `default_subagent_*`) ค่าโมเดลหลักของ Codex อยู่ `.codex/config.toml` และของ Claude อยู่ `.claude/settings.json` ทั้งสองมีผลเฉพาะ session ที่เปิดที่ root ซึ่งมีไฟล์นั้น ห้ามตั้ง `CLAUDE_CODE_SUBAGENT_MODEL` เพราะชนะทั้ง frontmatter และ `model` ของ Agent tool ค่าที่ผู้ใช้ตั้งผ่านหน้าจอ, CLI flag หรือ environment อาจมี precedence ต่างกัน ต้องบันทึก requested กับ actual แยกกันเสมอ ถ้า custom agent ของ runtime pin โมเดลไว้ ค่านั้นมี precedence สูงกว่า routing จึงต้องตรวจไฟล์ agent ด้วย

Config ใน workflow directory ไม่ได้อ้างว่ามีผลกับ project repo อื่นหรือแท็บที่เปิดค้างไว้ ถ้าต้องการให้มีผลที่ project root อื่น ให้คัดลอกจาก `templates/project-runtime/` ไปวางที่ root นั้นแล้วรวมกับค่าที่มีอยู่เดิม ไม่เขียนทับ และไม่แก้ config ของผู้ใช้โดยไม่ได้รับอนุญาต หลังเปิด session ใหม่ให้ตรวจ model และ effort ใน UI; bridge และ `spawn.mjs` ระบุ model และ effort ต่อคำสั่งจากตารางอยู่แล้วจึงไม่ต้องอาศัยการ inherit จากแท็บหลัก

ก่อนเชื่อว่าโมเดลหรือธงใดใช้ได้ ให้ตรวจกับ CLI ที่ติดตั้งจริงในเครื่อง เอกสารรุ่นหนึ่งไม่ยืนยันสิทธิ์ของอีกบัญชีหนึ่ง และ help ของ CLI ไม่ยืนยันว่า config หรือสิทธิ์โมเดลถูกต้อง

## การประเมินแบบไม่รู้เบื้องหลัง

งานที่ต้องให้ความเห็นโดยไม่รู้ประวัติการออกแบบ ต้องอยู่ในบริบทที่ไม่รับประวัติ, project sources หรือ memory ของทีมที่ทำงานนั้นมา CLI ที่ cwd อยู่ใน project อาจโหลด project instructions อัตโนมัติ จึง **ไม่ใช้ bridge ปกติรับรองการประเมินแบบปิดตา** ให้ใช้ native fresh context หรือ chat ที่พิสูจน์ได้ว่าไม่มีข้อมูลเฉลย หากยืนยันไม่ได้ให้ระบุว่าเป็นการประเมินที่มีข้อมูลเบื้องหลัง ไม่ลดเกณฑ์นี้เพื่อประหยัด

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
