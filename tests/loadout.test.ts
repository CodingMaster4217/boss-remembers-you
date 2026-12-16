import { describe, expect, it } from "vitest";
import { applyLoadout, isValidLoadout, togglePowerUp } from "../src/loadout";

describe("applyLoadout", () => {
  it("base kit: 100 HP, 12 damage, 58 range, 1 dash, no double jump, 3 potions", () => {
    const stats = applyLoadout([]);
    expect(stats).toEqual({
      maxHp: 100,
      slashDamage: 12,
      slashRange: 58,
      maxDashes: 1,
      canDoubleJump: false,
      potions: 3,
    });
  });

  it("each power-up applies exactly its advertised effect", () => {
    const stats = applyLoadout(["doubleJump", "damage", "extraDash"]);
    expect(stats.canDoubleJump).toBe(true);
    expect(stats.slashDamage).toBeCloseTo(15.6); // +30%
    expect(stats.maxDashes).toBe(2);

    const tanky = applyLoadout(["health", "range", "damage"]);
    expect(tanky.maxHp).toBe(130);
    expect(tanky.slashRange).toBeCloseTo(81.2); // +40%
    expect(tanky.canDoubleJump).toBe(false);
  });

  it("boss HP 480 takes 40 base slashes, ~31 with damage (design target 30-45)", () => {
    expect(Math.ceil(480 / applyLoadout([]).slashDamage)).toBe(40);
    expect(Math.ceil(480 / applyLoadout(["damage", "health", "range"]).slashDamage)).toBe(31);
  });
});

describe("loadout selection", () => {
  it("exactly 3 distinct power-ups is valid, anything else is not", () => {
    expect(isValidLoadout(["damage", "health", "range"])).toBe(true);
    expect(isValidLoadout(["damage", "health"])).toBe(false);
    expect(isValidLoadout(["damage", "health", "range", "extraDash"])).toBe(false);
    expect(isValidLoadout(["damage", "damage", "health"])).toBe(false);
  });

  it("toggling adds, removes, and refuses a 4th pick", () => {
    let chosen = togglePowerUp([], "damage");
    chosen = togglePowerUp(chosen, "health");
    chosen = togglePowerUp(chosen, "range");
    expect(chosen).toHaveLength(3);
    expect(togglePowerUp(chosen, "extraDash")).toHaveLength(3);
    expect(togglePowerUp(chosen, "health")).toEqual(["damage", "range"]);
  });
});
