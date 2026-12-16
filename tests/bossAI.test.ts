import { describe, expect, it } from "vitest";
import { attackWeights, pickWeighted, MOVE_DAMAGE, BOSS_MAX_HP } from "../src/bossAI";
import { startingGenome } from "../src/genes";
import type { FightContext } from "../src/bossAI";

const baseCtx: FightContext = {
  distance: 200,
  playerAirborne: false,
  playerHealing: false,
  phase2: false,
  loadout: ["doubleJump", "damage", "health"],
  playerDashHeavy: false,
  playerGroundHeavy: false,
};

describe("attackWeights counters", () => {
  const g = startingGenome();

  it("no double jump -> many more ground sweeps", () => {
    const withJump = attackWeights(g, baseCtx);
    const without = attackWeights(g, { ...baseCtx, loadout: ["damage", "health", "range"] });
    expect(without.sweep).toBeGreaterThan(withJump.sweep * 1.8);
  });

  it("extra dash -> more feints", () => {
    const normal = attackWeights(g, baseCtx);
    const extraDash = attackWeights(g, { ...baseCtx, loadout: ["doubleJump", "extraDash", "damage"] });
    expect(extraDash.feint).toBeGreaterThan(normal.feint * 1.5);
  });

  it("extra range -> keeps distance with projectiles, fewer slash combos", () => {
    const normal = attackWeights(g, { ...baseCtx, distance: 120 });
    const ranged = attackWeights(g, { ...baseCtx, distance: 120, loadout: ["range", "damage", "health"] });
    expect(ranged.projectile).toBeGreaterThan(normal.projectile);
    expect(ranged.slashCombo).toBeLessThan(normal.slashCombo);
  });

  it("heal-punish only appears while the player heals, scaled by its gene", () => {
    expect(attackWeights(g, baseCtx).healPunish).toBe(0);
    const healing = attackWeights(g, { ...baseCtx, playerHealing: true });
    const eager = attackWeights({ ...g, healPunish: 0.95 }, { ...baseCtx, playerHealing: true });
    expect(healing.healPunish).toBeGreaterThan(0);
    expect(eager.healPunish).toBeGreaterThan(healing.healPunish);
  });

  it("phase 2 unlocks aerial slam and barrage; phase 1 never picks them", () => {
    const p1 = attackWeights(g, { ...baseCtx, distance: 400 });
    expect(p1.aerialSlam).toBe(0);
    expect(p1.barrage).toBe(0);
    const p2 = attackWeights(g, { ...baseCtx, distance: 400, phase2: true });
    expect(p2.aerialSlam).toBeGreaterThan(0);
    expect(p2.barrage).toBeGreaterThan(0);
  });

  it("feint gene drives feint frequency; distance drives move choice", () => {
    const shy = attackWeights({ ...g, feintChance: 0.05 }, baseCtx);
    const tricky = attackWeights({ ...g, feintChance: 0.95 }, baseCtx);
    expect(tricky.feint).toBeGreaterThan(shy.feint * 2);

    const close = attackWeights(g, { ...baseCtx, distance: 80 });
    const far = attackWeights(g, { ...baseCtx, distance: 520 });
    expect(close.slashCombo).toBeGreaterThan(far.slashCombo);
    expect(far.projectile).toBeGreaterThan(close.projectile);
  });
});

describe("pickWeighted", () => {
  it("respects weights deterministically", () => {
    const weights = attackWeights(startingGenome(), { ...baseCtx, playerHealing: true });
    // A roll of 0 picks the first positive-weight move; near-1 picks the last.
    expect(pickWeighted(weights, () => 0)).toBe("slashCombo");
    const last = pickWeighted(weights, () => 0.999999);
    expect(weights[last]).toBeGreaterThan(0);
  });
});

describe("tuning sanity", () => {
  it("player dies in roughly 5-8 hits at 100 HP", () => {
    for (const dmg of Object.values(MOVE_DAMAGE)) {
      expect(dmg).toBeGreaterThanOrEqual(10);
      expect(dmg).toBeLessThanOrEqual(22);
    }
    expect(Math.ceil(100 / MOVE_DAMAGE.slashCombo)).toBe(8);
    expect(Math.ceil(100 / MOVE_DAMAGE.aerialSlam)).toBe(5);
    expect(BOSS_MAX_HP).toBe(480);
  });
});
