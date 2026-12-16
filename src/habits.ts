import type { PowerUpId } from "./loadout";

export type BossMoveId =
  | "slashCombo"
  | "lunge"
  | "sweep"
  | "projectile"
  | "feint"
  | "healPunish"
  | "aerialSlam"
  | "barrage"
  | "groundEruption";

export const MOVE_NAMES: Record<BossMoveId, string> = {
  slashCombo: "slash combo",
  lunge: "lunge",
  sweep: "ground sweep",
  projectile: "shadow bolt",
  feint: "feint punish",
  healPunish: "heal-punish rush",
  aerialSlam: "aerial slam",
  barrage: "projectile barrage",
  groundEruption: "ground eruption",
};

/** Everything the boss watches during one attempt. */
export interface AttemptHabits {
  durationSec: number;
  loadout: PowerUpId[];
  playerWon: boolean;
  causeOfDeath: BossMoveId | null;
  dashes: number;
  dashesTowardBoss: number;
  dashesAwayFromBoss: number;
  dashesDuringTelegraph: number;
  jumps: number;
  doubleJumps: number;
  airTimeSec: number;
  groundTimeSec: number;
  slashes: number;
  slashHits: number;
  /** Mean horizontal distance to the boss, sampled during the fight. */
  avgDistance: number;
  distanceSamples: number;
  potionsAttempted: number;
  potionsCompleted: number;
  potionsInterrupted: number;
  avgPotionDistance: number;
  feintsSeen: number;
  dashedOnFeint: number;
  feintPunishHits: number;
  comboHits: number;
  comboSwings: number;
  projectileShots: number;
  projectileHits: number;
  lungeAttempts: number;
  lungeHits: number;
  healPunishAttempts: number;
  healPunishHits: number;
  phase2DamageToPlayer: number;
  totalDamageToPlayer: number;
  damageToBoss: number;
  damageTakenByMove: Partial<Record<BossMoveId, number>>;
}

export function emptyHabits(loadout: PowerUpId[]): AttemptHabits {
  return {
    durationSec: 0,
    loadout: [...loadout],
    playerWon: false,
    causeOfDeath: null,
    dashes: 0,
    dashesTowardBoss: 0,
    dashesAwayFromBoss: 0,
    dashesDuringTelegraph: 0,
    jumps: 0,
    doubleJumps: 0,
    airTimeSec: 0,
    groundTimeSec: 0,
    slashes: 0,
    slashHits: 0,
    avgDistance: 0,
    distanceSamples: 0,
    potionsAttempted: 0,
    potionsCompleted: 0,
    potionsInterrupted: 0,
    avgPotionDistance: 0,
    feintsSeen: 0,
    dashedOnFeint: 0,
    feintPunishHits: 0,
    comboHits: 0,
    comboSwings: 0,
    projectileShots: 0,
    projectileHits: 0,
    lungeAttempts: 0,
    lungeHits: 0,
    healPunishAttempts: 0,
    healPunishHits: 0,
    phase2DamageToPlayer: 0,
    totalDamageToPlayer: 0,
    damageToBoss: 0,
    damageTakenByMove: {},
  };
}

export function sampleDistance(h: AttemptHabits, distance: number): void {
  h.distanceSamples += 1;
  h.avgDistance += (distance - h.avgDistance) / h.distanceSamples;
}

export function airTimeRatio(h: AttemptHabits): number {
  const total = h.airTimeSec + h.groundTimeSec;
  return total <= 0 ? 0 : h.airTimeSec / total;
}

export function slashAccuracy(h: AttemptHabits): number {
  return h.slashes <= 0 ? 0 : h.slashHits / h.slashes;
}

/** Plain-language observations for the learning screen and taunts. */
export function summarizeHabits(h: AttemptHabits): string[] {
  const out: string[] = [];
  if (h.dashes >= 3) {
    if (h.dashesAwayFromBoss > h.dashesTowardBoss * 1.5) {
      out.push("You dash away from danger more often than through it.");
    } else if (h.dashesTowardBoss > h.dashesAwayFromBoss * 1.5) {
      out.push("You dash aggressively, straight at the boss.");
    } else {
      out.push("You dash often, in both directions.");
    }
  }
  if (h.dashesDuringTelegraph >= 3) {
    out.push("You tend to dash as soon as an attack is telegraphed.");
  }
  const air = airTimeRatio(h);
  if (air > 0.45) out.push("You spend a lot of the fight in the air.");
  else if (air > 0 && air < 0.15 && h.durationSec > 10) {
    out.push("You rarely leave the ground.");
  }
  if (h.doubleJumps >= 3) out.push("You lean on your double jump to escape.");
  if (!h.loadout.includes("doubleJump")) {
    out.push("You came without a double jump — the ground is your only escape.");
  }
  if (h.loadout.includes("extraDash")) out.push("You brought an extra dash; one feint may not be enough.");
  if (h.loadout.includes("range")) out.push("Your long blade lets you strike from further away.");
  if (h.slashes >= 8) {
    out.push(
      slashAccuracy(h) > 0.6
        ? "Your slashes are patient and usually land."
        : "You slash a lot, and often at empty air.",
    );
  }
  if (h.distanceSamples > 20) {
    if (h.avgDistance < 140) out.push("You prefer fighting up close.");
    else if (h.avgDistance > 300) out.push("You prefer keeping your distance.");
  }
  if (h.potionsAttempted > 0) {
    if (h.potionsInterrupted > 0) out.push("You tried to heal within reach — and paid for it.");
    else if (h.avgPotionDistance > 320) out.push("You heal from far away, where it feels safe.");
    else out.push("You heal close to the boss, trusting the timing.");
  }
  if (h.feintsSeen > 0 && h.dashedOnFeint / h.feintsSeen >= 0.5) {
    out.push("You bite on feints and dash too early.");
  }
  if (h.causeOfDeath) {
    out.push(`The ${MOVE_NAMES[h.causeOfDeath]} finished you.`);
  }
  if (h.playerWon) out.push("You won — so it will study how, and return changed.");
  if (out.length === 0) out.push("It watched you, but you gave little away this time.");
  return out.slice(0, 6);
}

/** A habit-based taunt for the start of the next attempt. */
export function tauntFor(h: AttemptHabits | null, generation: number): string {
  if (!h) return "Come. Show me how you fight.";
  if (h.playerWon) return "You killed a shadow. I am the next one.";
  if (h.feintsSeen > 0 && h.dashedOnFeint / Math.max(1, h.feintsSeen) >= 0.5) {
    return "Still flinching at shadows?";
  }
  if (!h.loadout.includes("doubleJump")) return "No wings this time. The floor is mine.";
  if (h.loadout.includes("range")) return "A longer blade. I'll keep my distance.";
  if (h.potionsInterrupted > 0) return "Drink again. I dare you.";
  if (airTimeRatio(h) > 0.45) return "You love the air. I'll meet you there.";
  if (generation >= 5) return `Generation ${generation}. I know you now.`;
  return "Again. I remember everything.";
}
