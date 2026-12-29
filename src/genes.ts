import { airTimeRatio, slashAccuracy, type AttemptHabits } from "./habits";

export interface Genome {
  aggression: number;
  aimLead: number;
  dodgePunish: number;
  preferredRange: number;
  comboLength: number;
  feintChance: number;
  healPunish: number;
  phase2Trigger: number;
}

export type GeneId = keyof Genome;

export const GENE_IDS: GeneId[] = [
  "aggression",
  "aimLead",
  "dodgePunish",
  "preferredRange",
  "comboLength",
  "feintChance",
  "healPunish",
  "phase2Trigger",
];

export const GENE_LABELS: Record<GeneId, string> = {
  aggression: "Aggression",
  aimLead: "Aim leading",
  dodgePunish: "Dash punish",
  preferredRange: "Preferred range",
  comboLength: "Combo length",
  feintChance: "Feints",
  healPunish: "Heal punish",
  phase2Trigger: "Early phase 2",
};

export const GENE_MIN = 0.05;
export const GENE_MAX = 1;

export function startingGenome(): Genome {
  return {
    aggression: 0.35,
    aimLead: 0.3,
    dodgePunish: 0.3,
    preferredRange: 0.35,
    comboLength: 0.3,
    feintChance: 0.25,
    healPunish: 0.35,
    phase2Trigger: 0.4,
  };
}

export function clampGene(v: number): number {
  return Math.min(GENE_MAX, Math.max(GENE_MIN, v));
}

export function geneSum(g: Genome): number {
  return GENE_IDS.reduce((sum, id) => sum + g[id], 0);
}

/**
 * Shared trade-off budget: the total gene sum the boss may hold.
 * Grows every generation with NO cap (Aadi's call, Dec 29 2026: the boss
 * evolves indefinitely and eventually becomes impossible to beat). Early
 * on the budget forces specialisation; once it passes the maximum gene
 * sum (8 genes x 1.0, around generation 18) every gene can max out, and
 * ascension scaling (below) keeps the boss growing past that.
 */
export function geneBudget(generation: number): number {
  const gen = Math.max(1, generation);
  return 3.4 + (gen - 1) * 0.28; // gen 1: 3.40 … gen 10: 5.92 … gen 18: 8.16 … forever
}

/** Generation after which raw-stat ascension scaling kicks in. */
export const ASCENSION_START_GEN = 12;

export interface AscensionScale {
  hpMultiplier: number;
  damageMultiplier: number;
  speedMultiplier: number;
  decisionMultiplier: number; // >1 = decides faster
  telegraphScale: number; // <1 = shorter telegraphs (floor 0.45)
}

/**
 * Indefinite post-gene growth: from generation 13 on, HP and damage
 * compound every generation with no cap, so the boss eventually becomes
 * mathematically impossible to beat — that is the point of the game.
 * Speed/decision/telegraph pressure also keep rising (telegraphs floor
 * at 45% so attacks stay readable even when they are lethal).
 */
export function ascensionScale(generation: number): AscensionScale {
  const extra = Math.max(0, Math.floor(generation) - ASCENSION_START_GEN);
  return {
    hpMultiplier: Math.pow(1.06, extra),
    damageMultiplier: Math.pow(1.05, extra),
    speedMultiplier: 1 + 0.012 * extra,
    decisionMultiplier: 1 + 0.02 * extra,
    telegraphScale: Math.max(0.45, Math.pow(0.97, extra)),
  };
}

/** How well each gene performed / how relevant it was this attempt, 0..1. */
export function geneFitness(h: AttemptHabits): Record<GeneId, number> {
  const bossSuccess = h.playerWon ? 0.25 : 0.75;
  const damageRate = h.durationSec > 0 ? h.totalDamageToPlayer / h.durationSec : 0;
  const rangedShots = h.projectileShots + h.lungeAttempts;
  const rangedHits = h.projectileHits + h.lungeHits;
  return {
    aggression: clamp01(0.4 * bossSuccess + Math.min(0.6, damageRate / 6)),
    aimLead: rangedShots > 0 ? clamp01(rangedHits / rangedShots + 0.15) : 0.35,
    dodgePunish: clamp01(Math.min(1, h.dashes / 10) * 0.7 + (h.dashesDuringTelegraph >= 3 ? 0.3 : 0)),
    // Fitness here means "move preferred range toward where the player lives".
    preferredRange: clamp01(h.avgDistance / 480),
    comboLength: h.comboSwings > 0 ? clamp01(h.comboHits / h.comboSwings + 0.1) : 0.3,
    feintChance:
      h.feintsSeen > 0
        ? clamp01(h.dashedOnFeint / h.feintsSeen * 0.7 + (h.feintPunishHits > 0 ? 0.3 : 0))
        : h.dashes >= 6
          ? 0.65
          : 0.3,
    healPunish:
      h.potionsAttempted > 0
        ? clamp01(0.4 + (h.potionsInterrupted / h.potionsAttempted) * 0.6)
        : 0.3,
    phase2Trigger:
      h.totalDamageToPlayer > 0
        ? clamp01(0.3 + (h.phase2DamageToPlayer / h.totalDamageToPlayer) * 0.7)
        : 0.35,
  };
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export interface GeneChange {
  gene: GeneId;
  label: string;
  before: number;
  after: number;
  reason: string;
}

export interface EvolutionResult {
  genome: Genome;
  changes: GeneChange[];
  nextGeneration: number;
}

const REASONS: Record<GeneId, string> = {
  aggression: "pressure worked, so it presses harder",
  aimLead: "it learned to aim where you are going",
  dodgePunish: "your dashes became predictable",
  preferredRange: "it adjusted the distance it fights at",
  comboLength: "its combos found their mark",
  feintChance: "you react to its feints",
  healPunish: "healing near it is getting riskier",
  phase2Trigger: "its enrage came at the right time",
};

/**
 * One attempt = one generation.
 * Fit genes strengthen, weak genes drift/mutate (~10% chance each),
 * then the shared budget forces trade-offs. Pure given an rng.
 */
export function evolveGenome(
  genome: Genome,
  habits: AttemptHabits,
  generation: number,
  rng: () => number = Math.random,
): EvolutionResult {
  const fitness = geneFitness(habits);
  const next = { ...genome };

  for (const id of GENE_IDS) {
    const fit = fitness[id];
    if (id === "preferredRange") {
      // Drift toward the distance the player actually fights at.
      const target = 0.1 + fit * 0.8;
      next[id] = clampGene(genome[id] + (target - genome[id]) * 0.35);
    } else if (fit >= 0.55) {
      next[id] = clampGene(genome[id] + (fit - 0.4) * 0.16);
    } else if (fit <= 0.3) {
      next[id] = clampGene(genome[id] - 0.03);
    }
    // Mutation: ~10% per gene, more likely for weak genes.
    const mutationChance = fit <= 0.3 ? 0.22 : 0.1;
    if (rng() < mutationChance) {
      next[id] = clampGene(next[id] + (rng() - 0.5) * 0.16);
    }
  }

  // Loadout counters nudge the relevant genes directly.
  if (!habits.loadout.includes("doubleJump")) {
    next.aggression = clampGene(next.aggression + 0.03); // ground pressure / sweeps
  }
  if (habits.loadout.includes("extraDash")) {
    next.feintChance = clampGene(next.feintChance + 0.05);
  }
  if (habits.loadout.includes("range")) {
    next.preferredRange = clampGene(next.preferredRange + 0.06);
  }
  if (airTimeRatio(habits) > 0.45) {
    next.aimLead = clampGene(next.aimLead + 0.04);
  }
  if (slashAccuracy(habits) > 0.6 && habits.slashes >= 8) {
    next.dodgePunish = clampGene(next.dodgePunish + 0.04);
  }

  // Trade-off budget: if over, shave the excess off proportionally,
  // protecting the fittest gene a little. Early generations must
  // specialise; the budget outgrows the gene maximum around gen 18.
  const budget = geneBudget(generation + 1);
  // Iterate: clamping at GENE_MIN can leave a residue to redistribute.
  for (let pass = 0; pass < 8 && geneSum(next) > budget + 1e-9; pass++) {
    const excess = geneSum(next) - budget;
    const reducible = GENE_IDS.filter((id) => next[id] > GENE_MIN + 1e-9);
    if (reducible.length === 0) break;
    const totalWeight = reducible.reduce((s, id) => s + (1.2 - fitness[id]), 0);
    for (const id of reducible) {
      const share = ((1.2 - fitness[id]) / totalWeight) * excess;
      next[id] = clampGene(next[id] - share);
    }
  }

  const changes: GeneChange[] = GENE_IDS.filter(
    (id) => Math.abs(next[id] - genome[id]) >= 0.015,
  )
    .map((id) => ({
      gene: id,
      label: GENE_LABELS[id],
      before: genome[id],
      after: next[id],
      reason: REASONS[id],
    }))
    .sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before));

  return { genome: next, changes, nextGeneration: generation + 1 };
}

/** Derived boss behaviour numbers from genes + ascension (pure + testable). */
export function bossDerivedStats(g: Genome, phase2: boolean, generation = 1) {
  const boost = phase2 ? 1.15 : 1;
  const asc = ascensionScale(generation);
  return {
    moveSpeed: (125 + g.aggression * 115) * boost * asc.speedMultiplier,
    decisionIntervalSec: Math.max(
      0.12,
      (1.15 - g.aggression * 0.75) / boost / asc.decisionMultiplier,
    ),
    preferredDistance: 90 + g.preferredRange * 260,
    comboSwings: 2 + Math.round(g.comboLength * 3), // 2..5
    /** Fraction of boss HP at which phase 2 triggers (0.40..0.65). */
    phase2Threshold: 0.4 + g.phase2Trigger * 0.25,
    aimLeadFactor: g.aimLead,
    damageMultiplier: (phase2 ? 1.1 : 1) * asc.damageMultiplier,
  };
}
