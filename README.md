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

**Live version:** https://codingmaster4217.github.io/boss-remembers-you/ — hosted on
GitHub Pages, auto-deployed by GitHub Actions on every push to `main` (tests + build run
first; see `.github/workflows/deploy.yml`).

> **Live Server will NOT work.** This is TypeScript + Vite, so the `.ts` files must be
> compiled/served by Vite. Opening `index.html` directly or via VS Code Live Server gives a
> blank page / module MIME errors. Always use `npm run dev` (or `npm run build` +
> `npm run preview`).

Other commands:

```bash
npm test        # vitest unit tests (genes, habits, loadout, boss AI, MLP prediction)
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

The boss's genome, generation, wins and attempts persist in `localStorage`, along with the
move-prediction dataset and trained MLP weights (separate versioned key). Use the
**Wipe boss memory** button under the game to reset everything — genome, generation,
dataset and weights — to a fresh generation 1.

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
| M | Mute / unmute sound |
| R | Abandon attempt (back to prep room; boss learns nothing) |
| Enter / click | Leave the learning screen |

## The learning system

- **Genome (8 genes, 0–1):** `aggression`, `aimLead`, `dodgePunish`, `preferredRange`,
  `comboLength`, `feintChance`, `healPunish`, `phase2Trigger`. Genes drive real behaviour:
  attack-choice weights, spacing, projectile/lunge aim-leading, combo length (2–5 swings),
  feint frequency, heal-punish reaction speed, dash-punish chances, and the phase-2 HP
  threshold (40–65%).
- **Evolution:** fit genes strengthen, weak genes mutate (~10% chance each, more for weak
  genes), and a shared **trade-off budget** limits the total gene sum — so early on it
  specialises instead of maxing everything. **There is no cap:** the budget grows every
  generation forever and genes grow past 1.0, and **behavioral ascension** unlocks new
  behaviour instead of inflating stats — feint chains (gen 13+), eruption + simultaneous
  projectile volley (16+), teleport behind you into a combo (19+), phase 3 at 25% HP
  (25+), extra combo swings (28+), a rising MLP prediction-bias cap, faster decisions and
  shrinking telegraphs (floored at 45%). HP and damage never scale. The boss is meant to
  eventually become impossible to beat because there is too much to dodge at once — your
  score is how many generations you survive.

### Move prediction (MLP from scratch)

On top of gene evolution, the boss learns to predict your **next action**:

- **Logging:** every 0.2s during a fight it snapshots the state and labels it with your
  next distinct action within 0.35s — one of `dashLeft`, `dashRight`, `jump`, `slash`,
  `potion`, `none`. Dataset capped at the most recent 4,000 moments, persisted in
  `localStorage`. Abandoning an attempt (R) discards its samples: it learns nothing.
- **Features (23, normalised):** signed distance to the boss, grounded/height, your
  velocity and facing, boss state (one-hot) and move category, phase 2, both HP
  fractions, potions/dashes left, loadout flags, arena position, drinking flag.
- **Baseline:** a dumb conditional-frequency table (boss state × grounded × distance
  bucket, Laplace-smoothed, falling back to overall frequencies). This is the bar.
- **MLP:** 23 → 24 tanh hidden → 6 softmax, hand-written backpropagation of cross-entropy
  with Adam, mini-batches, L2 decay and inverse-√frequency class weights (so the dominant
  "none" class doesn't swallow rare actions). No ML libraries. Trained **between attempts
  only**, on at most 1,400 recent samples for 14 epochs (well under a second).
- **Honest evaluation:** after each attempt, baseline and MLP are trained on *earlier*
  attempts only and scored on the attempt you just played (held out), then the MLP is
  retrained on everything. The learning screen shows both accuracies, the sample count,
  and one plain-language prediction ("When it telegraphs up close, it expects you to dash
  left (42%)"). With too little data it says "still learning" instead of inventing numbers.
- **Fairness caps:** predictions only influence the boss once ≥150 moments are logged.
  They bias attack-choice weights by at most **1.8×** (and at least 0.7×) — predicted dash
  → more feints, predicted jump → more anti-air, predicted slash → more spacing/punish,
  predicted potion → more pressure, predicted nothing → more aggression. Damage, speed,
  telegraphs and reaction time are never touched; every attack stays dodgeable.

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
  single slash (sword visual lengthens with Long Blade),
  3 interruptible 0.5s potions healing 20%
- Arena: flat floor + 2 side platforms (one-way: jump up through them, land on top;
  both player and boss can land on them)
- Boss: all 7 telegraphed attacks + phase 2 at ~50% HP (stat boost, aerial slam,
  projectile barrage, enrage visual), habit/loadout taunts, extending-line telegraphs (red line reaches max reach = attack fires)
- Learning: full habit tracking (incl. loadout), 8-gene genome with fitness, mutation,
  trade-off budget with no cap + behavioral ascension unlocks from generation 13;
  genes visibly drive behaviour, evolution never plateaus
- Learning screen between attempts (observations + gene changes + move-prediction
  baseline-vs-MLP accuracy), wins/generation score, `localStorage` persistence,
  memory-wipe button
- Move prediction: 0.2s action logging, conditional-frequency baseline, from-scratch MLP
  (23→24→6, Adam, class-weighted) trained between attempts with held-out evaluation,
  fairness-capped attack-choice bias once ≥150 samples exist
- HUD: player HP, potions, dash pips, boss HP bar with phase-2 tick, generation/wins,
  chosen loadout; pause (Esc/P) and abandon attempt (R)
- CC0 art & sound (see Assets below): castle background, pixel-art power-up/potion/door
  icons, additive slash/magic/flame effects, hit/dash/potion/door/eruption/phase-2 sounds
  (M mutes); canvas-drawn knight silhouettes, particles, screen shake, damage numbers
- Unit tests for the pure logic: gene evolution/budget, habit summarising, loadout math,
  attack-weight counters, MLP learning vs baseline on a synthetic pattern, labelling,
  dataset cap, save migration

## Still to implement / polish later

- Knight sprite animation and music (silhouettes are still canvas-drawn; no music track yet)
- Gamepad support and control remapping (keyboard/mouse only for MVP)
- Playtest tuning: boss HP/damage, telegraph lengths, gene step sizes, budget curve,
  prediction bias strength
- Extra fairness/UX: damage-direction indicator, attempt history graph of gene evolution,
  shareable "generation reached" result

## Assets (free, CC0)

All third-party art/audio is **CC0 / public domain** — full table in
[CREDITS.md](CREDITS.md):

- **Castle background** — ansimuz, *Gothicvania Patreon's Collection* (Old Dark Castle
  interior), CC0 — https://opengameart.org/content/gothicvania-patreons-collection
- **Slash / magic / flame effects** — Kenney *Particle Pack*, CC0 —
  https://kenney.nl/assets/particle-pack
- **Power-up, potion and door icons** — Kenney *Tiny Dungeon*, CC0 —
  https://kenney.nl/assets/tiny-dungeon
- **Slash, dash, door, potion sounds** — Kenney *RPG Audio*, CC0 —
  https://kenney.nl/assets/rpg-audio
- **Hit, hurt, eruption, phase-2 sounds** — Kenney *Impact Sounds*, CC0 —
  https://kenney.nl/assets/impact-sounds

Originals live in `assets-src/`; they are embedded as base64 data URIs in the generated
`src/assets.ts` (the repo's snapshot push only carries UTF-8 text files). Regenerate after
changing `assets-src/` with `python3 scripts/embed-assets.py`. Sound starts on the first
key press/click (browser autoplay rules); **M** mutes.

## Tech

TypeScript + canvas, no game framework. Vite for dev/build, vitest for tests, no backend.
Code layout: `src/game.ts` (engine + rendering), `src/genes.ts` (genome/evolution),
`src/habits.ts` (tracking/observations/taunts), `src/loadout.ts` (power-ups),
`src/bossAI.ts` (attack weights/tuning + prediction bias), `src/predictor.ts` (action
logging, features, baseline, training/evaluation), `src/mlp.ts` (from-scratch MLP),
`src/assets.ts` (generated embedded CC0 assets), `src/audio.ts` (sound bank),
`src/main.ts` (boot). Pure logic is unit-tested in `tests/`.
