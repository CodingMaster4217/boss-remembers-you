export type PowerUpId = "doubleJump" | "damage" | "extraDash" | "health" | "range";

export interface PowerUp {
  id: PowerUpId;
  name: string;
  short: string;
  description: string;
}

export const POWER_UPS: PowerUp[] = [
  { id: "doubleJump", name: "Double Jump", short: "2× Jump", description: "Jump again in mid-air" },
  { id: "damage", name: "Heavy Blade", short: "+30% dmg", description: "+30% slash damage" },
  { id: "extraDash", name: "Extra Dash", short: "2× Dash", description: "2 dashes before touching ground" },
  { id: "health", name: "Extra Health", short: "+30 HP", description: "+30 max HP" },
  { id: "range", name: "Long Blade", short: "+40% range", description: "+40% slash range" },
];

export const BASE_PLAYER = {
  maxHp: 100,
  slashDamage: 12,
  slashRange: 58,
  maxDashes: 1,
  potions: 3,
} as const;

export interface PlayerStats {
  maxHp: number;
  slashDamage: number;
  slashRange: number;
  maxDashes: number;
  canDoubleJump: boolean;
  potions: number;
}

/** Pure loadout math: exactly the chosen power-ups modify the base kit. */
export function applyLoadout(chosen: readonly PowerUpId[]): PlayerStats {
  const has = (id: PowerUpId) => chosen.includes(id);
  return {
    maxHp: BASE_PLAYER.maxHp + (has("health") ? 30 : 0),
    slashDamage: BASE_PLAYER.slashDamage * (has("damage") ? 1.3 : 1),
    slashRange: BASE_PLAYER.slashRange * (has("range") ? 1.4 : 1),
    maxDashes: BASE_PLAYER.maxDashes + (has("extraDash") ? 1 : 0),
    canDoubleJump: has("doubleJump"),
    potions: BASE_PLAYER.potions,
  };
}

export function isValidLoadout(chosen: readonly PowerUpId[]): boolean {
  return chosen.length === 3 && new Set(chosen).size === 3;
}

/** Toggle a pedestal selection; a 4th pick is refused (must deselect first). */
export function togglePowerUp(chosen: readonly PowerUpId[], id: PowerUpId): PowerUpId[] {
  if (chosen.includes(id)) return chosen.filter((c) => c !== id);
  if (chosen.length >= 3) return [...chosen];
  return [...chosen, id];
}
