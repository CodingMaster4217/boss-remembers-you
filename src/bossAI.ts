import type { Genome } from "./genes";
import type { BossMoveId } from "./habits";
import type { PowerUpId } from "./loadout";

export interface FightContext {
  distance: number;
  playerAirborne: boolean;
  playerHealing: boolean;
  phase2: boolean;
  loadout: readonly PowerUpId[];
  /** Player dashed a lot / on telegraphs last attempt or this one. */
  playerDashHeavy: boolean;
  playerGroundHeavy: boolean;
}

export type AttackWeights = Record<BossMoveId, number>;

/**
 * Pure attack-choice weights. Genes, distance, phase and the player's
 * loadout all shape what The Shadow picks — this is where "learning"
 * becomes visible behaviour.
 */
export function attackWeights(g: Genome, ctx: FightContext): AttackWeights {
  const d = ctx.distance;
  const close = d < 150;
  const mid = d >= 150 && d < 340;
  const far = d >= 340;

  const w: AttackWeights = {
    slashCombo: close ? 3 + g.aggression * 3 : mid ? 0.6 : 0.05,
    lunge: mid ? 2.2 + g.aggression * 2 : far ? 1.2 : 0.4,
    sweep: close || mid ? 1.4 : 0.2,
    projectile: far ? 2.6 : mid ? 1.1 : 0.15,
    feint: (close || mid ? 0.5 : 0.1) + g.feintChance * 3.2,
    healPunish: ctx.playerHealing ? 2 + g.healPunish * 8 : 0,
    aerialSlam: ctx.phase2 && (mid || far) ? 1.6 + g.aggression * 1.5 : 0,
    barrage: ctx.phase2 && (mid || far) ? 1.4 : 0,
    // Big ground eruption: available in both phases, buffed in phase 2
    // (wider/taller/stronger — see groundEruptionZone + MOVE_DAMAGE use).
    groundEruption: (0.9 + g.aggression * 1.2) * (ctx.phase2 ? 1.5 : 1),
  };

  // Loadout counters.
  if (!ctx.loadout.includes("doubleJump")) {
    w.sweep *= 2.1; // ground is their only escape
    w.groundEruption *= 1.5;
  }
  if (ctx.loadout.includes("extraDash")) w.feint *= 1.9; // bait the first dash
  if (ctx.loadout.includes("range")) {
    w.projectile *= 1.8; // stay out of the long blade's reach
    w.slashCombo *= 0.6;
  }
  if (ctx.loadout.includes("doubleJump") && ctx.playerAirborne) {
    w.projectile *= 1.5;
    if (ctx.phase2) w.aerialSlam *= 1.4;
  }

  // Habit counters.
  if (ctx.playerDashHeavy) w.feint *= 1.6;
  if (ctx.playerGroundHeavy) {
    w.sweep *= 1.6;
    w.groundEruption *= 1.7; // punish camping on the floor
  }
  if (ctx.playerAirborne) {
    w.sweep *= 0.35; // sweeps whiff under jumpers
    w.groundEruption *= 0.35;
  }

  return w;
}

export function pickWeighted(weights: AttackWeights, rng: () => number): BossMoveId {
  const entries = Object.entries(weights) as [BossMoveId, number][];
  const total = entries.reduce((s, [, v]) => s + Math.max(0, v), 0);
  if (total <= 0) return "lunge";
  let roll = rng() * total;
  for (const [id, v] of entries) {
    roll -= Math.max(0, v);
    if (roll <= 0) return id;
  }
  return entries[entries.length - 1]?.[0] ?? "lunge";
}

export const MOVE_DAMAGE: Record<BossMoveId, number> = {
  slashCombo: 14, // per swing
  lunge: 18,
  sweep: 16,
  projectile: 12,
  feint: 16, // the punish hit
  healPunish: 15,
  aerialSlam: 22,
  barrage: 10, // per bolt
  groundEruption: 18, // phase 2 uses 24 before the phase-2 damage multiplier
};

/**
 * Ground eruption zone: shadow spikes erupt from the floor across
 * ~65% of the arena width, centred on the boss when the telegraph
 * starts (locked, so the player can run/jump/platform out of it).
 * Phase 2 buff: ~75% of the arena, taller spikes.
 */
export function groundEruptionZone(
  bossCenterX: number,
  arenaWidth: number,
  phase2: boolean,
): { x: number; w: number; height: number } {
  const w = arenaWidth * (phase2 ? 0.75 : 0.65);
  const height = phase2 ? 98 : 70;
  const x = Math.min(Math.max(0, bossCenterX - w / 2), arenaWidth - w);
  return { x, w, height };
}

export const BOSS_MAX_HP = 480; // 40 base slashes (12 dmg), ~31 with +30% damage
