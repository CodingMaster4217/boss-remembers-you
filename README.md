# The Boss Remembers You — learning boss fight

A browser game with **one boss fight and nothing else**. You fight **The Shadow**, a pure
black silhouette knight in a dark dungeon, side-scrolling Hollow Knight-style. Every attempt
is one generation: the boss tracks how you fight — dash habits, air time, slash aggression,
preferred distance, potion habits, feint reactions, cause of death, and even your power-up
loadout — then evolves an 8-gene behaviour genome and comes back countering you. Win, and
the next generation returns with your habits memorised. Score = wins / generations survived.

## How to run

```bash
npm install
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173).

> **Live Server will NOT work.** This is TypeScript + Vite, so the `.ts` files must be
> compiled/served by Vite. Opening `index.html` directly or via VS Code Live Server gives a
> blank page / module MIME errors. Always use `npm run dev` (or `npm run build` +
> `npm run preview`).

Other commands:

```bash
npm test        # vitest unit tests (genes, habits, loadout, boss AI weights)
npm run build   # type-check + production build into dist/
```

## How to play

1. **Prep room** — walk to a pedestal and press **F** (or click it) to choose exactly
   **3 of 5** power-ups. Slash the training dummy to test your blade. The arena door only
   opens with exactly 3 chosen.
2. **Fight** — kill The Shadow before it kills you. At 50% HP (the gold tick on its health
   bar; the exact point drifts as it learns) it enrages: slight stat boost plus two new
   attacks.
3. **Learning screen** — after every death *or* win, see what it noticed about you and how
   its genes changed. Then you're back in the prep room: change your loadout to adapt back,
   because it counters your loadout too (no double jump → more ground sweeps; extra dash →
   more feints; long blade → it keeps its distance and shoots).

The boss's genome, generation, wins and attempts persist in `localStorage`. Use the
**Wipe boss memory** button under the game to reset it to generation 1.

### Power-ups (choose 3)

| Power-up | Effect |
|---|---|
| Double Jump | Jump again in mid-air (base kit is a single jump) |
| Heavy Blade | +30% slash damage |
| Extra Dash | 2 dashes before touching the ground |
| Extra Health | +30 max HP |
| Long Blade | +40% slash range |

### Controls

| Input | Action |
|---|---|
| A / D | Move |
| W | Jump (again mid-air with Double Jump) |
| Shift | Dash (brief i-frames, resets on ground touch) |
| Left-click / E | Slash (one sword, one slash) |
| Q | Potion — 3 per attempt, heals 20% HP over 0.5s, interrupted by damage |
| F | Interact (pedestals, arena door, leave learning screen) |
| Esc / P | Pause |
| R | Abandon attempt (back to prep room; boss learns nothing) |
| Enter / click | Leave the learning screen |

## The learning system

- **Genome (8 genes, 0–1):** `aggression`, `aimLead`, `dodgePunish`, `preferredRange`,
  `comboLength`, `feintChance`, `healPunish`, `phase2Trigger`. Genes drive real behaviour:
  attack-choice weights, spacing, projectile/lunge aim-leading, combo length (2–5 swings),
  feint frequency, heal-punish reaction speed, dash-punish chances, and the phase-2 HP
  threshold (40–65%).
- **Evolution:** fit genes strengthen, weak genes mutate (~10% chance each, more for weak
  genes), and a shared **trade-off budget** caps the total gene sum — so it specialises
  instead of maxing everything. The budget grows per generation and hard-caps around
  **generation 18**, after which changes halve. Strategy adapts, not raw stats: every attack
  stays telegraphed and dodgeable.

### Boss attacks

Slash combo · lunge · ground sweep (jump it) · shadow bolt (aim-led) · feint-into-punish
(don't dash early) · heal-punish rush (don't drink in reach) · ground eruption (shadow
spikes cover ~65% of the arena — jump, platform, or run out of the marked zone) — plus
phase-2 aerial slam and projectile barrage. In phase 2 the eruption is buffed: ~75% of
the arena, taller spikes, more damage, used more often. It also taunts you based on your
habits and loadout.

### Tuning defaults (to be playtested)

- Player: 100 HP (130 with Extra Health), slash 12 dmg (15.6 with Heavy Blade), run 285 px/s.
- Boss: 480 HP — 40 base slashes, ~31 with Heavy Blade. Damage per move: slash 14/swing,
  lunge 18, sweep 16, bolt 12, feint punish 16, heal-punish 15, aerial slam 22, barrage
  10/bolt, ground eruption 18 (24 in phase 2, before the phase-2 multiplier) — so the player dies in roughly 5–8 hits. Phase 2: +15% speed, +10% damage.

## Implemented (MVP)

- Prep room: 5 pedestals (F/click), exactly-3 rule enforced by the door, training dummy,
  loadout changeable after every attempt, locked during the fight
- Player kit: run, jump, double jump (power-up), dash with i-frames resetting on ground (0.1s cooldown between dashes),
  single slash (faint reach indicator shows exact hit distance, extending with Long Blade),
  3 interruptible 0.5s potions healing 20%
- Arena: flat floor + 2 side platforms (one-way: jump up through them, land on top;
  both player and boss can land on them)
- Boss: all 7 telegraphed attacks + phase 2 at ~50% HP (stat boost, aerial slam,
  projectile barrage, enrage visual), habit/loadout taunts, telegraph danger zones
- Learning: full habit tracking (incl. loadout), 8-gene genome with fitness, mutation,
  trade-off budget and generation-18 cap; genes visibly drive behaviour
- Learning screen between attempts (observations + gene changes), wins/generation score,
  `localStorage` persistence, memory-wipe button
- HUD: player HP, potions, dash pips, boss HP bar with phase-2 tick, generation/wins,
  chosen loadout; pause (Esc/P) and abandon attempt (R)
- Greybox silhouette art (canvas-drawn knights, dungeon, torches), particles, screen shake,
  damage numbers
- Unit tests for the pure logic: gene evolution/budget, habit summarising, loadout math,
  attack-weight counters

## Still to implement / polish later

- MLP move-prediction stretch goal (predict the player's next action, not just habits)
- Real art/animation/sound (sprites, slash effects, music, hit sounds) — currently greybox
- Gamepad support and control remapping (keyboard/mouse only for MVP)
- Playtest tuning: boss HP/damage, telegraph lengths, gene step sizes, budget curve
- Extra fairness/UX: damage-direction indicator, attempt history graph of gene evolution,
  shareable "generation reached" result
- Hosting (static build in `dist/` can go to GitHub Pages etc. — not set up yet)

## Tech

TypeScript + canvas, no game framework. Vite for dev/build, vitest for tests, no backend.
Code layout: `src/game.ts` (engine + rendering), `src/genes.ts` (genome/evolution),
`src/habits.ts` (tracking/observations/taunts), `src/loadout.ts` (power-ups),
`src/bossAI.ts` (attack weights/tuning), `src/main.ts` (boot). Pure logic is unit-tested
in `tests/`.
