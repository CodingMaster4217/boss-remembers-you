#!/usr/bin/env python3
"""Embed the CC0 assets in assets-src/ as base64 data URIs in src/assets.ts.

Why: the GitHub snapshot push used for this repo only carries UTF-8 text
files, so binary assets travel inside a generated TypeScript module instead.
Re-run after changing anything in assets-src/:

    python3 scripts/embed-assets.py

Sources / licences (all CC0 / public domain — see CREDITS.md):
  - castle-background.png : ansimuz, Gothicvania Patreon's Collection
    (Old Dark Castle interior background)
    https://opengameart.org/content/gothicvania-patreons-collection
  - slash_03/magic_04/flame_05.png : Kenney Particle Pack
    https://kenney.nl/assets/particle-pack
  - icon-*.png : Kenney Tiny Dungeon
    https://kenney.nl/assets/tiny-dungeon
  - slash/dash/door/potion.ogg : Kenney RPG Audio
    https://kenney.nl/assets/rpg-audio
  - hit-boss/hurt/eruption/phase2.ogg : Kenney Impact Sounds
    https://kenney.nl/assets/impact-sounds
"""

import base64
import pathlib
import textwrap

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "assets-src"
OUT = ROOT / "src" / "assets.ts"

# (export name, filename, mime type)
ASSETS = [
    ("castleBackground", "castle-background.png", "image/png"),
    ("slashEffect", "slash_03.png", "image/png"),
    ("magicEffect", "magic_04.png", "image/png"),
    ("flameEffect", "flame_05.png", "image/png"),
    ("iconDoubleJump", "icon-double-jump.png", "image/png"),
    ("iconHeavyBlade", "icon-heavy-blade.png", "image/png"),
    ("iconExtraDash", "icon-extra-dash.png", "image/png"),
    ("iconHealth", "icon-health.png", "image/png"),
    ("iconLongBlade", "icon-long-blade.png", "image/png"),
    ("iconPotion", "icon-potion.png", "image/png"),
    ("iconDoor", "icon-door.png", "image/png"),
    # Player knight poses sliced from Aadi's Nano Banana sprite sheet
    # (assets-src/player-sheet-source.jpg), tinted light steel.
    ("playerIdle", "player-idle.png", "image/png"),
    ("playerRun", "player-run.png", "image/png"),
    ("playerJump", "player-jump.png", "image/png"),
    ("playerDash", "player-dash.png", "image/png"),
    ("playerSlashWindup", "player-slash-windup.png", "image/png"),
    ("playerSlashStrike", "player-slash-strike.png", "image/png"),
    ("playerHurt", "player-hurt.png", "image/png"),
    ("playerKneel", "player-kneel.png", "image/png"),
    # Boss poses sliced from Aadi's Nano Banana sprite sheet
    # (assets-src/boss-sheet-source.jpg), kept pure black with white eyes.
    ("playerRunStrip", "player-run-strip.png", "image/png"),
    ("playerIdleStrip", "player-idle-strip.png", "image/png"),
    ("playerSlashStrip", "player-slash-strip.png", "image/png"),
    ("playerDashStrip", "player-dash-strip.png", "image/png"),
    ("playerHurtStrip", "player-hurt-strip.png", "image/png"),
    ("playerDeathStrip", "player-death-strip.png", "image/png"),
    ("bossIdle", "boss-idle.png", "image/png"),
    ("bossSlash", "boss-slash.png", "image/png"),
    ("bossLunge", "boss-lunge.png", "image/png"),
    ("bossSweep", "boss-sweep.png", "image/png"),
    ("bossCast", "boss-cast.png", "image/png"),
    ("bossLeap", "boss-leap.png", "image/png"),
    ("bossEnraged", "boss-enraged.png", "image/png"),
    ("bossHurt", "boss-hurt.png", "image/png"),
    ("bossIdleStrip", "boss-idle-strip.png", "image/png"),
    ("bossWalkStrip", "boss-walk-strip.png", "image/png"),
    ("bossSlashStrip", "boss-slash-strip.png", "image/png"),
    ("bossLungeStrip", "boss-lunge-strip.png", "image/png"),
    ("bossCastStrip", "boss-cast-strip.png", "image/png"),
    ("bossLeapStrip", "boss-leap-strip.png", "image/png"),
    ("bossHurtStrip", "boss-hurt-strip.png", "image/png"),
    ("bossDeathStrip", "boss-death-strip.png", "image/png"),
    ("slashSound", "slash.ogg", "audio/ogg"),
    ("dashSound", "dash.ogg", "audio/ogg"),
    ("doorSound", "door.ogg", "audio/ogg"),
    ("potionSound", "potion.ogg", "audio/ogg"),
    ("hitBossSound", "hit-boss.ogg", "audio/ogg"),
    ("hurtSound", "hurt.ogg", "audio/ogg"),
    ("eruptionSound", "eruption.ogg", "audio/ogg"),
    ("phase2Sound", "phase2.ogg", "audio/ogg"),
]

HEADER = """\
/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: python3 scripts/embed-assets.py
 *
 * Free CC0 / public-domain assets embedded as base64 data URIs (the repo's
 * snapshot push only carries UTF-8 text files). Originals live in
 * assets-src/. Full credits in CREDITS.md:
 *
 * - castleBackground: ansimuz, Gothicvania Patreon's Collection
 *   (Old Dark Castle interior background), CC0
 *   https://opengameart.org/content/gothicvania-patreons-collection
 * - slashEffect / magicEffect / flameEffect: Kenney Particle Pack, CC0
 *   https://kenney.nl/assets/particle-pack
 * - icon*: Kenney Tiny Dungeon, CC0
 *   https://kenney.nl/assets/tiny-dungeon
 * - slashSound / dashSound / doorSound / potionSound: Kenney RPG Audio, CC0
 *   https://kenney.nl/assets/rpg-audio
 * - hitBossSound / hurtSound / eruptionSound / phase2Sound:
 *   Kenney Impact Sounds, CC0
 *   https://kenney.nl/assets/impact-sounds
 */
"""


def main() -> None:
    chunks = [HEADER]
    for name, filename, mime in ASSETS:
        data = (SRC_DIR / filename).read_bytes()
        b64 = base64.b64encode(data).decode("ascii")
        wrapped = "\n".join(
            f'  "{line}" +' for line in textwrap.wrap(b64, 100)
        ).rstrip(" +")
        chunks.append(
            f"// {filename} ({len(data)} bytes)\n"
            f"export const {name} =\n"
            f'  "data:{mime};base64," +\n{wrapped};\n'
        )
    OUT.write_text("\n".join(chunks))
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {len(ASSETS)} assets)")


if __name__ == "__main__":
    main()
