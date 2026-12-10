# เพิ่ม persona ใน Virtual Office / Add a persona to the Virtual Office

## ภาษาไทย

**วิธีที่ง่ายที่สุด (round 12):** บอกอั่งเปาใน Console เช่น "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst" แล้วกด **สร้าง** บนการ์ดที่ขึ้นมา หรือรันเองใน terminal:

```bash
aw persona add --id kanom --name "ขนม" --name-en Khanom --role "Data Analyst" --room research --permissions dev --dry-run
aw persona add --id kanom --name "ขนม" --name-en Khanom --role "Data Analyst" --room research --permissions dev --yes
aw persona list · aw persona show kanom · aw persona remove kanom --yes
```

`aw persona add` เขียนเฉพาะ `persona/<id>.md` และ `.claude/agents/<id>.md` (ให้อั่งเปาเรียกด้วย Agent tool ได้) และตรวจค่าทุกช่องอย่างเข้มงวด — ดู `office/README.md` → *Persona ใหม่และการขออนุมัติ* · ถ้าต้องการเขียนไฟล์เอง ทำตามขั้นตอนด้านล่าง

1. สร้างไฟล์ Markdown เช่น `persona/kanom.md` ใน workspace ที่ติดตั้ง Virtual Office แล้ว เขียนคำอธิบายบทบาทและแนวทางทำงานในเนื้อหาไฟล์ Office อ่านไฟล์ระดับแรกใน `persona/`, `.claude/agents/` และ `.agents/agents/` เมื่อมี ID ซ้ำ จะใช้ไฟล์ persona ก่อน แล้วตามด้วย Claude และ Agents
2. ใส่บล็อก `office` ด้านบนไฟล์ระหว่าง `---` ถ้าต้องการตั้งชื่อใน Office หรือกำหนดหน้าตาแมวเอง ใช้ช่องว่างสำหรับย่อหน้าและระบุ `match` เป็นรายการในบรรทัดเดียวตามตัวอย่างด้านล่าง
3. เปิด `aw office` แล้วเรียก persona ด้วย ID ชื่อไทย ชื่ออังกฤษ หรือคำใน `match` เช่น `kanom` หรือ `Data Analyst` ระบบจับคู่ชื่ออังกฤษโดยไม่สนตัวพิมพ์เล็กใหญ่

| ฟิลด์ | ความหมาย |
| --- | --- |
| `id` | ID ถาวรของ persona ค่าเริ่มต้นคือชื่อไฟล์ที่ตัด `.md` ออก ใช้ a–z, 0–9, `_` และ `-` ได้สูงสุด 64 ตัว โดยขึ้นต้นด้วยตัวอักษรหรือตัวเลข |
| `name`, `name_en` | ชื่อที่แสดงในภาษาไทยและอังกฤษ ถ้าไม่ระบุ จะใช้ชื่อจาก frontmatter ระดับบนหรือ ID |
| `match` | ชื่อเรียกเพิ่มเติม เช่น `[ขนม, Data Analyst]` เพื่อจับคู่ agent type หรือชื่อบทบาท |
| `room` | ห้องประจำ เลือก `head`, `dev`, `qa`, `design`, `research` หรือ `hotdesk` ค่าเริ่มต้นคือ `hotdesk` |
| `permissions` | สิทธิ์ `dev` (อ่าน+เขียน), `qa` (อ่านอย่างเดียว), `ux` (อ่าน+เขียน) หรือ `research` (+ WebSearch/WebFetch) ค่าเริ่มต้นตามห้อง (research → research, qa → qa, design → ux, อื่นๆ → dev) · ไม่มีวันเป็น orchestrator |
| `sprite` | เลือกสไปรต์จากรายการด้านล่าง หรือให้ Office เลือกจาก ID |
| `fur`, `accent` | สีขนและสีเน้นแบบ `"#RRGGBB"` ระบุเฉพาะสีที่ต้องการเปลี่ยนได้ |
| `accessory` | เลือก `glasses`, `bow`, `beret`, `headphones`, `scarf` หรือ `none` |
| `roam` | `false` = อยู่ห้องประจำเสมอ ไม่ย้ายไปห้องตามประเภทงาน ค่าเริ่มต้นคือย้ายได้ (ใช้กับ 5 บทบาทหลักได้ เช่น `persona/qa-lead.md`) |

Office โหลดได้สูงสุด 50 บทบาท รวมอั่งเปา พายุ ใต้ฝุ่น ติ่มซำ และโบนัส โดยจำกัดไฟล์ละ 64 KB ทั้งห้าบทบาทใช้สไปรต์ประจำตัวและปรับชื่อหรือคำจับคู่ในบล็อก `office` ได้ เมื่อ persona ใหม่ใช้สไปรต์ซ้ำกัน Office จะเปลี่ยนสีตัวที่มาทีหลังตามลำดับ ID

ใช้ `aw office --draw kanom --dry-run` เพื่อตรวจ task packet ด้วย bridge โดยไม่เปิด worker จากนั้นใช้ `aw office --draw kanom` เพื่อส่งงานให้ `timsum@codex` (round 12: worker วาดลง `.office/sprites/kanom.png` แล้วคำสั่งนี้ตรวจ PNG และติดตั้งให้ เพราะ `office/` เป็น protected path) เมื่อมีไฟล์ `office/web/assets/sprites/custom/kanom.png` Office จะเลือกไฟล์นี้ก่อนสไปรต์จาก pool แต่ละเฟรมมีขนาด 32×32 พิกเซล และแถวแอนิเมชันตรงกับ `office/web/assets/sprites/manifest.json`

## English

**Easiest (round 12):** ask Angpao in the Console, for example "create a new persona called Khanom, a Data Analyst", and press **Create** on the card — or run `aw persona add --id kanom --name "ขนม" --name-en Khanom --role "Data Analyst" --room research --permissions dev [--dry-run | --yes]` yourself (`aw persona list | show <id> | remove <id>`). It writes only `persona/<id>.md` and `.claude/agents/<id>.md` (so Angpao can call the persona with the Agent tool) and validates every field strictly — see `office/README.md` → *New personas and approvals*. To write the file by hand:

1. Create a Markdown file such as `persona/kanom.md` in the workspace where Virtual Office is installed. Put the role description and working instructions in the body. Office reads top-level Markdown files in `persona/`, `.claude/agents/`, and `.agents/agents/`. Duplicate IDs use the persona file first, followed by Claude and Agents definitions.
2. Add the optional `office` block at the top between `---` lines to set display names or customize the cat. Indent with spaces and keep `match` on one line, as in the example below.
3. Open `aw office`. Use the persona ID, either display name, or a `match` keyword such as `kanom` or `Data Analyst` when referring to the role. English matching is case-insensitive.

| Field | Meaning |
| --- | --- |
| `id` | Stable persona ID. Defaults to the Markdown filename without `.md`. Use up to 64 letters a–z, digits, underscores, or hyphens, starting with a letter or digit. |
| `name`, `name_en` | Thai and English display names. Defaults come from top-level frontmatter or the ID. |
| `match` | Additional aliases for agent types and role names, such as `[ขนม, Data Analyst]`. |
| `room` | Home room. Choose `head`, `dev`, `qa`, `design`, `research`, or `hotdesk`. Defaults to `hotdesk`. |
| `permissions` | `dev` (read + write), `qa` (read-only), `ux` (read + write) or `research` (+ WebSearch/WebFetch). Defaults from the room (research → research, qa → qa, design → ux, otherwise dev). Never orchestrator. |
| `sprite` | Choose a pool sprite below, or let Office select one from the ID. |
| `fur`, `accent` | Optional fur and accent colors in `"#RRGGBB"` format. Set either or both. |
| `accessory` | Choose `glasses`, `bow`, `beret`, `headphones`, `scarf`, or `none`. |
| `roam` | `false` pins the persona to its home room, so it never moves to a task room. It roams by default. Also works for the five built-ins, for example in `persona/qa-lead.md`. |

Office loads up to 50 roles, including Angpao, Phayu, Taifoon, Timsum, and Bonus, and reads up to 64 KB per file. The five built-ins keep their own sprites and accept display name and alias overrides in the `office` block. When new personas share a pool sprite, Office recolors later roles in ID order.

Run `aw office --draw kanom --dry-run` to validate the task packet with the bridge without starting a worker. Run `aw office --draw kanom` to send the drawing task to `timsum@codex` (round 12: the worker draws `.office/sprites/kanom.png`; the command checks the PNG and installs it, since `office/` is protected). When `office/web/assets/sprites/custom/kanom.png` is present, Office prefers it to a pool sprite. The sheet uses 32×32 pixel frames and the animation rows in `office/web/assets/sprites/manifest.json`.

## ตัวอย่าง / Example

```yaml
---
office:
  id: kanom
  name: ขนม
  name_en: Khanom
  match: [ขนม, Data Analyst, Analyst]
  room: research
  permissions: dev
  sprite: pool-siamese
  fur: "#c58b5a"
  accent: "#3a7bd5"
  accessory: glasses
  roam: false
---
```

### สไปรต์ที่เลือกได้ / Pool sprites

- `pool-cow`
- `pool-orange`
- `pool-tuxedo`
- `pool-khaomanee`
- `pool-siamese`
- `pool-mainecoon`

---

<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->
