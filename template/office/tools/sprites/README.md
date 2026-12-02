# Office art pipeline (dev only, never in the npm package)

What is in git and what is not:

| Path | In git | What it is |
|---|---|---|
| `world/build_sheets.py`, `cats/build_cats.py`, `import_packs.py`, `build.mjs`, `effects.mjs`, `pixels.mjs`, `palette.json` | yes | the build scripts |
| `world/*.png` + `world/sheets.json`, `cats/*.png` + `cats/cats.json` | yes | the built, approved sheets (small) |
| `world/PREVIEW.png`, `world/preview-scene.png`, `cats/*-PREVIEW.png` | yes | review images |
| `world/source/prompts.md` | yes | the exact image prompts of every world source atlas |
| `world/source/*.png`, `cats/source/*.png` | **no** (`.gitignore`) | the large generated SOURCE atlases (~19 MB) |
| `../../web/assets/sprites/*` | yes | what the office loads (`world.png` atlas, cat sheets, `manifest.json`) |

You do **not** need the source atlases to run, test or package the office: the built sheets and `web/assets` are committed.

## Rebuilding the sheets

You only need this to change the art.

1. Put the source atlases back:
   - `world/source/`: `tree`, `beds`, `boss`, `coding`, `coding_desk`, `art`, `lab_library`, `lounge`, `exterior`, `floors_walls` (`.png`)
   - `cats/source/`: `cast`, `gestures`, `poses`, `shorthair` (`.png`)

   Copy them from the team's art archive (the approved v1.8.0 packs). To make new ones instead, regenerate each world atlas from its prompt in `world/source/prompts.md`, using the office concept image as the style reference. Generated art is not deterministic, so check every crop in the review images.
2. Build (Python 3 with Pillow; `build_sheets.py` also needs NumPy):
   ```bash
   python3 office/tools/sprites/world/build_sheets.py   # → world/*.png, sheets.json, PREVIEW.png
   python3 office/tools/sprites/cats/build_cats.py      # → cats/*.png, cats.json, previews
   python3 office/tools/sprites/import_packs.py         # → web/assets/sprites (atlas + cat sheets + manifest)
   node office/tools/sprites/build.mjs                  # fx sheet only
   ```
3. Run the office tests (`node --test test/*.test.mjs`). `test/r20-art.test.mjs` checks the manifest and the sheets.
