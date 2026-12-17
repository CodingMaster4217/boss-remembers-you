# Credits — free CC0 assets

All third-party art and audio in this game is **CC0 / public domain**: free
to use, including commercially, with no attribution required. Credited here
anyway, because these packs are great.

| Asset(s) in game | Pack | Author | Licence | Source |
|---|---|---|---|---|
| Castle interior background (`castle-background.png`) | Gothicvania Patreon's Collection — Old Dark Castle interior background | ansimuz | CC0 / public domain | https://opengameart.org/content/gothicvania-patreons-collection |
| Slash swoosh, magic star, flame (`slash_03.png`, `magic_04.png`, `flame_05.png`) | Particle Pack | Kenney | CC0 | https://kenney.nl/assets/particle-pack |
| Power-up / potion / door icons (`icon-*.png`) | Tiny Dungeon | Kenney | CC0 | https://kenney.nl/assets/tiny-dungeon |
| Slash, dash, door, potion sounds (`slash.ogg`, `dash.ogg`, `door.ogg`, `potion.ogg`) | RPG Audio | Kenney | CC0 | https://kenney.nl/assets/rpg-audio |
| Hit, hurt, eruption, phase-2 sounds (`hit-boss.ogg`, `hurt.ogg`, `eruption.ogg`, `phase2.ogg`) | Impact Sounds | Kenney | CC0 | https://kenney.nl/assets/impact-sounds |

The knight silhouettes, dungeon fallback, telegraphs, particles and UI are
drawn in code (`src/game.ts`).

## How assets are stored

Originals live in `assets-src/`. They are embedded into the game as base64
data URIs in the generated `src/assets.ts` (the repo's snapshot push only
carries UTF-8 text files, so binaries travel inside a text module). After
changing anything in `assets-src/`, regenerate with:

```bash
python3 scripts/embed-assets.py
```
