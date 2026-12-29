import { describe, expect, it } from "vitest";
import {
  bossDerivedStats,
  evolveGenome,
  geneBudget,
  geneSum,
  startingGenome,
  behavioralAscension,
  GENE_MIN,
  GENE_IDS,
} from "../src/genes";
import { emptyHabits } from "../src/habits";

/** Deterministic rng cycling through fixed values. */
function seeded(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length] ?? 0.5;
}

describe("gene budget", () => {
  it("grows per generation with no cap (indefinite evolution)", () => {
    expect(geneBudget(1)).toBeLessThan(geneBudget(5));
    expect(geneBudget(5)).toBeLessThan(geneBudget(10));
    expect(geneBudget(10)).toBeLessThan(geneBudget(18));
    expect(geneBudget(18)).toBeLessThan(geneBudget(30));
    expect(geneBudget(30)).toBeLessThan(geneBudget(100));
    // Budget eventually outgrows a gene sum of 1.0 per gene.
    expect(geneBudget(30)).toBeGreaterThan(8);
  });

  it("behavioral ascension unlocks new behaviour, never stats", () => {
    expect(behavioralAscension(12).feintChains).toBe(0);
    expect(behavioralAscension(13).feintChains).toBe(1);
    expect(behavioralAscension(22).feintChains).toBe(2);
    expect(behavioralAscension(15).volleyCount).toBe(0);
    expect(behavioralAscension(16).volleyCount).toBeGreaterThan(0);
    expect(behavioralAscension(18).teleportChance).toBe(0);
    expect(behavioralAscension(19).teleportChance).toBeGreaterThan(0);
    expect(behavioralAscension(24).phase3).toBe(false);
    expect(behavioralAscension(25).phase3).toBe(true);
    expect(behavioralAscension(28).extraComboSwings).toBe(1);
    expect(behavioralAscension(60).extraComboSwings).toBeGreaterThan(5);
    // Prediction cap and pressure keep growing; telegraphs floor readable.
    expect(behavioralAscension(12).predictionBiasCap).toBeCloseTo(1.8);
    expect(behavioralAscension(50).predictionBiasCap).toBeGreaterThan(4);
    expect(behavioralAscension(500).telegraphScale).toBe(0.45);
    // Damage never ascends.
    const g = startingGenome();
    expect(bossDerivedStats(g, false, 100).damageMultiplier).toBe(1);
    expect(bossDerivedStats(g, true, 100).damageMultiplier).toBeCloseTo(1.1);
  });

  it("starting genome fits inside the generation-1 budget", () => {
    expect(geneSum(startingGenome())).toBeLessThanOrEqual(geneBudget(1) + 0.001);
  });
});

describe("evolveGenome", () => {
  it("keeps every gene clamped and respects the trade-off budget", () => {
    let genome = startingGenome();
    for (let gen = 1; gen <= 16; gen++) {
      const habits = emptyHabits(["doubleJump", "damage", "extraDash"]);
      habits.durationSec = 60;
      habits.dashes = 14;
      habits.dashesDuringTelegraph = 8;
      habits.feintsSeen = 4;
      habits.dashedOnFeint = 4;
      habits.feintPunishHits = 2;
      habits.potionsAttempted = 2;
      habits.potionsInterrupted = 2;
      habits.comboSwings = 10;
      habits.comboHits = 8;
      habits.projectileShots = 6;
      habits.projectileHits = 5;
      habits.totalDamageToPlayer = 100;
      habits.phase2DamageToPlayer = 60;
      habits.causeOfDeath = "feint";
      const result = evolveGenome(genome, habits, gen, seeded([0.99]));
      genome = result.genome;
      for (const id of GENE_IDS) {
        expect(genome[id]).toBeGreaterThanOrEqual(GENE_MIN);
        expect(Number.isFinite(genome[id])).toBe(true); // no upper gene cap
      }
      expect(geneSum(genome)).toBeLessThanOrEqual(geneBudget(gen + 1) + 0.02);
      expect(result.nextGeneration).toBe(gen + 1);
    }
  });

  it("strengthens feintChance when the player bites on feints / brings extra dash", () => {
    const habits = emptyHabits(["extraDash", "damage", "health"]);
    habits.durationSec = 45;
    habits.dashes = 12;
    habits.feintsSeen = 5;
    habits.dashedOnFeint = 5;
    habits.feintPunishHits = 3;
    const before = startingGenome();
    const { genome } = evolveGenome(before, habits, 1, seeded([0.99]));
    expect(genome.feintChance).toBeGreaterThan(before.feintChance);
  });

  it("strengthens healPunish when heals get interrupted", () => {
    const habits = emptyHabits(["doubleJump", "damage", "health"]);
    habits.durationSec = 45;
    habits.potionsAttempted = 3;
    habits.potionsInterrupted = 3;
    const before = startingGenome();
    const { genome } = evolveGenome(before, habits, 1, seeded([0.99]));
    expect(genome.healPunish).toBeGreaterThan(before.healPunish);
  });

  it("moves preferredRange outward against a long-blade, keep-away player", () => {
    const habits = emptyHabits(["range", "damage", "health"]);
    habits.durationSec = 45;
    habits.avgDistance = 420;
    habits.distanceSamples = 200;
    const before = startingGenome();
    const { genome } = evolveGenome(before, habits, 1, seeded([0.99]));
    expect(genome.preferredRange).toBeGreaterThan(before.preferredRange);
  });

  it("reports human-readable changes", () => {
    const habits = emptyHabits(["extraDash", "damage", "health"]);
    habits.feintsSeen = 4;
    habits.dashedOnFeint = 4;
    const { changes } = evolveGenome(startingGenome(), habits, 1, seeded([0.99]));
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      expect(change.label.length).toBeGreaterThan(0);
      expect(change.reason.length).toBeGreaterThan(0);
    }
  });
});

describe("bossDerivedStats", () => {
  it("genes actually change behaviour numbers", () => {
    const timid = { ...startingGenome(), aggression: 0.05, comboLength: 0.05, phase2Trigger: 0.05 };
    const fierce = { ...startingGenome(), aggression: 0.95, comboLength: 0.95, phase2Trigger: 0.95 };
    expect(bossDerivedStats(fierce, false).moveSpeed)
      .toBeGreaterThan(bossDerivedStats(timid, false).moveSpeed);
    expect(bossDerivedStats(fierce, false).decisionIntervalSec)
      .toBeLessThan(bossDerivedStats(timid, false).decisionIntervalSec);
    expect(bossDerivedStats(fierce, false).comboSwings).toBe(5);
    expect(bossDerivedStats(timid, false).comboSwings).toBe(2);
    // Higher phase2Trigger = enrages earlier (at a higher HP fraction).
    expect(bossDerivedStats(fierce, false).phase2Threshold)
      .toBeGreaterThan(bossDerivedStats(timid, false).phase2Threshold);
    expect(bossDerivedStats(fierce, false).phase2Threshold).toBeLessThanOrEqual(0.65);
  });

  it("phase 2 is a slight boost, not a stat wall", () => {
    const g = startingGenome();
    const p1 = bossDerivedStats(g, false);
    const p2 = bossDerivedStats(g, true);
    expect(p2.moveSpeed / p1.moveSpeed).toBeCloseTo(1.15);
    expect(p2.damageMultiplier).toBe(1.1);
  });
});
