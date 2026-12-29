import {
  attackWeights,
  pickWeighted,
  groundEruptionZone,
  MOVE_DAMAGE,
  BOSS_MAX_HP,
} from "./bossAI";
import {
  behavioralAscension,
  bossDerivedStats,
  evolveGenome,
  startingGenome,
  type EvolutionResult,
  type Genome,
} from "./genes";
import {
  emptyHabits,
  sampleDistance,
  summarizeHabits,
  tauntFor,
  type AttemptHabits,
  type BossMoveId,
} from "./habits";
import { Mlp } from "./mlp";
import {
  ACTION_CLASSES,
  ActionLogger,
  FEATURE_COUNT,
  PREDICTION_MIN_SAMPLES,
  PREDICTION_STORAGE_KEY,
  SAMPLE_INTERVAL_SEC,
  appendSamples,
  extractFeatures,
  parsePredictionStore,
  serializePredictionStore,
  trainAndEvaluate,
  type ActionClass,
  type ActionSample,
  type PredictionSummary,
} from "./predictor";
import {
  bossCast,
  bossIdleStrip,
  bossWalkStrip,
  bossSlashStrip,
  bossLungeStrip,
  bossCastStrip,
  bossLeapStrip,
  bossHurtStrip,
  bossDeathStrip,
  bossEnraged,
  bossHurt,
  bossIdle,
  bossLeap,
  bossLunge,
  bossSlash,
  bossSweep,
  castleBackground,
  flameEffect,
  iconDoor,
  iconDoubleJump,
  iconExtraDash,
  iconHealth,
  iconHeavyBlade,
  iconLongBlade,
  iconPotion,
  magicEffect,
  playerDash,
  playerHurt,
  playerIdle,
  playerJump,
  playerKneel,
  playerRun,
  playerRunStrip,
  playerIdleStrip,
  playerSlashStrip,
  playerDashStrip,
  playerHurtStrip,
  playerDeathStrip,
  playerSlashStrike,
  playerSlashWindup,
  slashEffect,
} from "./assets";
import { sounds } from "./audio";
import {
  applyLoadout,
  isValidLoadout,
  togglePowerUp,
  POWER_UPS,
  type PlayerStats,
  type PowerUpId,
} from "./loadout";

export const VIEW_W = 960;
export const VIEW_H = 540;
const FLOOR_Y = 470;
const GRAVITY = 1650;
const STORAGE_KEY = "boss-remembers-you-v1";

type Screen = "prep" | "fight" | "learning";
type BossState = "intro" | "idle" | "telegraph" | "attack" | "recover" | "dead";

interface Platform { x: number; y: number; w: number }
const ARENA_PLATFORMS: Platform[] = [
  { x: 105, y: 352, w: 215 },
  { x: 640, y: 352, w: 215 },
];

interface Body {
  x: number; y: number; w: number; h: number;
  vx: number; vy: number; facing: 1 | -1; grounded: boolean;
}

interface Projectile {
  x: number; y: number; vx: number; vy: number; r: number;
  damage: number; move: BossMoveId;
}

interface Particle {
  x: number; y: number; vx: number; vy: number; life: number;
  text?: string; color: string;
}

interface SaveData {
  version: 2;
  genome: Genome;
  generation: number;
  wins: number;
  attempts: number;
  lastHabits: AttemptHabits | null;
}

/**
 * Parse a saved game, migrating the pre-MLP format (no version field)
 * forward without wiping the boss: genome/generation/wins/attempts
 * and last habits all carry over; prediction data lives in its own
 * versioned key (see predictor.ts).
 */
export function parseSaveData(raw: string | null): SaveData | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<Omit<SaveData, "version">> & {
      version?: number;
    };
    if (!data.genome || typeof data.generation !== "number") return null;
    if (data.version !== undefined && data.version !== 1 && data.version !== 2) {
      return null;
    }
    return {
      version: 2,
      genome: { ...startingGenome(), ...data.genome },
      generation: Math.max(1, Math.floor(data.generation)),
      wins: data.wins ?? 0,
      attempts: data.attempts ?? 0,
      lastHabits: data.lastHabits ?? null,
    };
  } catch {
    return null;
  }
}

const TELEGRAPH_SEC: Record<BossMoveId, number> = {
  slashCombo: 0.45,
  lunge: 0.5,
  sweep: 0.55,
  projectile: 0.45,
  feint: 0.42,
  healPunish: 0.25,
  aerialSlam: 0.45,
  barrage: 0.5,
  groundEruption: 0.65, // big move, generous telegraph
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function overlap(a: Body, b: Body): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function centerX(b: Body): number { return b.x + b.w / 2; }
function centerY(b: Body): number { return b.y + b.h / 2; }

/** Embedded CC0 artwork (data URIs from src/assets.ts; see CREDITS.md). */
const IMAGE_SOURCES = {
  castleBackground,
  slashEffect,
  magicEffect,
  flameEffect,
  iconDoubleJump,
  iconHeavyBlade,
  iconExtraDash,
  iconHealth,
  iconLongBlade,
  iconPotion,
  iconDoor,
  playerIdle,
  playerRun,
  playerRunStrip,
  playerIdleStrip,
  playerSlashStrip,
  playerDashStrip,
  playerHurtStrip,
  playerDeathStrip,
  playerJump,
  playerDash,
  playerSlashWindup,
  playerSlashStrike,
  playerHurt,
  playerKneel,
  bossIdle,
  bossSlash,
  bossLunge,
  bossSweep,
  bossCast,
  bossLeap,
  bossEnraged,
  bossHurt,
  bossIdleStrip,
  bossWalkStrip,
  bossSlashStrip,
  bossLungeStrip,
  bossCastStrip,
  bossLeapStrip,
  bossHurtStrip,
  bossDeathStrip,
} as const;
type ImageId = keyof typeof IMAGE_SOURCES;

/** Pedestal icon per power-up (Kenney Tiny Dungeon, CC0). */
const POWER_UP_ICONS: Record<PowerUpId, ImageId> = {
  doubleJump: "iconDoubleJump",
  damage: "iconHeavyBlade",
  extraDash: "iconExtraDash",
  health: "iconHealth",
  range: "iconLongBlade",
};

export class Game {
  private ctx: CanvasRenderingContext2D;
  private screen: Screen = "prep";
  private paused = false;
  private keys = new Set<string>();
  private pressed = new Set<string>();
  private clickQueue: { x: number; y: number }[] = [];
  private lastTime = 0;
  private time = 0;
  private shake = 0;
  private message = "";
  private messageTimer = 0;

  // Persistent boss memory.
  private genome: Genome = startingGenome();
  private generation = 1;
  private wins = 0;
  private attempts = 0;
  private lastHabits: AttemptHabits | null = null;

  // Move prediction (MLP + baseline + logged dataset).
  private predictionDataset: ActionSample[] = [];
  private predictionModel: Mlp | null = null;
  private lastPrediction: PredictionSummary | null = null;
  private actionLogger: ActionLogger | null = null;
  private fightTime = 0;
  private predictionSampleTimer = 0;

  // Prep room.
  private selected: PowerUpId[] = [];
  private dummyFlash = 0;
  private pedestalX = [140, 255, 370, 485, 600];
  private dummy: Body = { x: 706, y: FLOOR_Y - 64, w: 34, h: 64, vx: 0, vy: 0, facing: -1, grounded: true };
  private doorX = 842;

  // Player.
  private player: Body = this.freshPlayer();
  private stats: PlayerStats = applyLoadout([]);
  private playerHp = 100;
  private potions = 3;
  private dashesLeft = 1;
  private dashTimer = 0;
  /** Seconds until the next dash may start (0.1s gap after a dash ends). */
  private dashCooldown = 0;
  private dashDir: 1 | -1 = 1;
  private iframes = 0;
  private slashTimer = 0;
  private slashCooldown = 0;
  private slashHitDone = false;
  private doubleJumpUsed = false;
  private potionChannel = 0;
  private potionElapsed = 0;
  private playerFlash = 0;
  private runCycle = 0;

  // Boss.
  private boss: Body = this.freshBoss();
  private bossHp = BOSS_MAX_HP;
  private bossMaxHp = BOSS_MAX_HP; // HP never ascends; behaviour does
  private bossState: BossState = "idle";
  private bossTimer = 0;
  private bossMove: BossMoveId = "slashCombo";
  private bossFlash = 0;
  private phase2 = false;
  private phase3 = false;
  private feintChainsLeft = 0;
  private decisionTimer = 1;
  private swingIndex = 0;
  private swingTimer = 0;
  private swingHitDone = false;
  private attackHitDone = false;
  private feintStage = 0;
  private barrageFired = 0;
  private eruption = { x: 0, w: 0, height: 70 };
  private slamLanded = false;
  private taunt = "";
  private tauntTimer = 0;
  private willPunishHeal = false;
  private healReactionTimer = 0;
  private quickTelegraph = false;
  private telegraphTotal = 0.45;

  private projectiles: Projectile[] = [];
  private particles: Particle[] = [];
  private habits: AttemptHabits = emptyHabits([]);
  private lockedLoadout: PowerUpId[] = [];
  private endingTimer = -1;
  private playerWonAttempt = false;
  private learning: {
    result: EvolutionResult;
    observations: string[];
    won: boolean;
    prediction: PredictionSummary;
  } | null = null;
  private sampleTimer = 0;
  private prevDashTimer = 0;
  private images = new Map<ImageId, HTMLImageElement>();

  constructor(private canvas: HTMLCanvasElement, private onStatus: (msg: string) => void) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
    this.loadImages();
    this.loadSave();
    this.loadPrediction();
    this.resetToPrep("Choose exactly 3 power-ups (walk to a pedestal and press F, or click it), then use the door.");
    this.bindInput();
  }

  start(): void {
    const loop = (t: number) => {
      const dt = this.lastTime ? Math.min(0.033, (t - this.lastTime) / 1000) : 0.016;
      this.lastTime = t;
      if (!this.paused) this.update(dt);
      this.render();
      this.pressed.clear();
      this.clickQueue = [];
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  wipeMemory(): void {
    this.genome = startingGenome();
    this.generation = 1;
    this.wins = 0;
    this.attempts = 0;
    this.lastHabits = null;
    // Prediction memory goes too: dataset, trained weights, baseline stats.
    this.predictionDataset = [];
    this.predictionModel = null;
    this.lastPrediction = null;
    this.actionLogger = null;
    try { localStorage.removeItem(PREDICTION_STORAGE_KEY); } catch { /* blocked */ }
    this.save();
    this.resetToPrep("The boss's memory is wiped. Generation 1 awaits.");
    this.onStatus(
      "Boss memory wiped: genome, generation, wins, attempts and move-prediction data reset.",
    );
  }

  // ---- setup / persistence -------------------------------------------------

  private freshPlayer(): Body {
    return { x: 64, y: FLOOR_Y - 52, w: 28, h: 52, vx: 0, vy: 0, facing: 1, grounded: true };
  }
  private freshBoss(): Body {
    return { x: 700, y: FLOOR_Y - 80, w: 46, h: 80, vx: 0, vy: 0, facing: -1, grounded: true };
  }

  /** Decode embedded artwork; no-op where Image doesn't exist (tests). */
  private loadImages(): void {
    if (typeof Image === "undefined") return;
    for (const [id, src] of Object.entries(IMAGE_SOURCES) as [ImageId, string][]) {
      try {
        const img = new Image();
        img.src = src;
        this.images.set(id, img);
      } catch {
        // Broken asset: rendering falls back to the drawn greybox.
      }
    }
  }

  /** Loaded image or null (not decoded yet / unavailable) -> fallback art. */
  private image(id: ImageId): HTMLImageElement | null {
    const img = this.images.get(id);
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  /**
   * Draw a white particle sprite (Kenney Particle Pack) additively,
   * centred at (x, y). Additive blending makes the white shape glow
   * against the dark dungeon without needing a tint.
   */
  private drawEffect(
    id: ImageId, x: number, y: number, size: number,
    alpha: number, rotation = 0, flipX = false,
  ): void {
    const img = this.image(id);
    if (!img || alpha <= 0) return;
    const c = this.ctx;
    c.save();
    c.translate(x, y);
    if (flipX) c.scale(-1, 1);
    if (rotation) c.rotate(rotation);
    c.globalAlpha = clamp(alpha, 0, 1);
    c.globalCompositeOperation = "lighter";
    c.drawImage(img, -size / 2, -size / 2, size, size);
    c.restore();
  }

  /** Pixel-art icon (Kenney Tiny Dungeon), centred, smoothing off. */
  private drawIcon(id: ImageId, cx: number, cy: number, size: number): boolean {
    const img = this.image(id);
    if (!img) return false;
    const c = this.ctx;
    c.save();
    c.imageSmoothingEnabled = false;
    c.drawImage(img, cx - size / 2, cy - size / 2, size, size);
    c.restore();
    return true;
  }

  private loadSave(): void {
    try {
      const data = parseSaveData(localStorage.getItem(STORAGE_KEY));
      if (!data) return;
      this.genome = data.genome;
      this.generation = data.generation;
      this.wins = data.wins;
      this.attempts = data.attempts;
      this.lastHabits = data.lastHabits;
    } catch {
      // Corrupt save: start fresh rather than crash.
    }
  }

  private save(): void {
    const data: SaveData = {
      version: 2,
      genome: this.genome,
      generation: this.generation,
      wins: this.wins,
      attempts: this.attempts,
      lastHabits: this.lastHabits,
    };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch { /* storage full/blocked */ }
  }

  private loadPrediction(): void {
    try {
      const store = parsePredictionStore(
        localStorage.getItem(PREDICTION_STORAGE_KEY),
      );
      this.predictionDataset = store.samples;
      this.lastPrediction = store.lastSummary;
      this.predictionModel = store.weights ? Mlp.deserialize(store.weights) : null;
      if (
        this.predictionModel &&
        (this.predictionModel.inputSize !== FEATURE_COUNT ||
          this.predictionModel.outputSize !== ACTION_CLASSES.length)
      ) {
        this.predictionModel = null; // stale architecture: retrain next attempt
      }
    } catch {
      this.predictionDataset = [];
      this.predictionModel = null;
      this.lastPrediction = null;
    }
  }

  private savePrediction(): void {
    try {
      localStorage.setItem(
        PREDICTION_STORAGE_KEY,
        serializePredictionStore({
          version: 1,
          samples: this.predictionDataset,
          weights: this.predictionModel ? this.predictionModel.serialize() : null,
          lastSummary: this.lastPrediction,
        }),
      );
    } catch { /* storage full/blocked */ }
  }

  /** Current fight snapshot as MLP features (see predictor.ts list). */
  private currentFeatures(): number[] {
    const p = this.player;
    return extractFeatures({
      playerX: centerX(p),
      bossX: centerX(this.boss),
      arenaWidth: VIEW_W,
      playerGrounded: p.grounded,
      heightAboveFloor: FLOOR_Y - (p.y + p.h),
      playerVx: p.vx,
      playerVy: p.vy,
      playerFacing: p.facing,
      bossState: this.bossState,
      bossMove: this.bossMove,
      bossVx: this.boss.vx,
      phase2: this.phase2,
      playerHpFrac: this.playerHp / this.stats.maxHp,
      bossHpFrac: this.bossHp / this.bossMaxHp,
      potionsLeft: this.potions,
      dashesLeft: this.dashesLeft,
      playerHealing: this.potionChannel > 0,
      loadout: this.lockedLoadout,
    });
  }

  private recordPlayerAction(action: ActionClass): void {
    if (this.screen !== "fight" || this.endingTimer >= 0) return;
    this.actionLogger?.recordAction(action, this.fightTime);
  }

  /** Predicted next-action probabilities, once enough data exists. */
  private predictedActionProbs(): number[] | undefined {
    if (!this.predictionModel) return undefined;
    if (this.predictionDataset.length < PREDICTION_MIN_SAMPLES) return undefined;
    return this.predictionModel.predictProbs(this.currentFeatures());
  }

  private bindInput(): void {
    window.addEventListener("keydown", (e) => {
      sounds.unlock(); // first gesture enables audio (autoplay policy)
      const key = e.key.toLowerCase();
      if (!e.repeat && key === "m") {
        this.say(sounds.toggleMute() ? "Sound muted (M to unmute)." : "Sound on (M to mute).", 2);
      }
      if ([" ", "arrowup", "arrowdown"].includes(key)) e.preventDefault();
      if (!e.repeat) this.pressed.add(key === "shift" ? "shift" : key);
      this.keys.add(key);
      if (!e.repeat && (key === "escape" || key === "p")) {
        if (this.screen !== "learning") this.paused = !this.paused;
      }
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    this.canvas.addEventListener("mousedown", (e) => {
      sounds.unlock();
      const rect = this.canvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * VIEW_W;
      const y = ((e.clientY - rect.top) / rect.height) * VIEW_H;
      this.clickQueue.push({ x, y });
      this.pressed.add("click");
    });
  }

  private say(msg: string, seconds = 3.5): void {
    this.message = msg;
    this.messageTimer = seconds;
  }

  private resetToPrep(msg?: string): void {
    this.screen = "prep";
    this.paused = false;
    this.player = this.freshPlayer();
    this.stats = applyLoadout(this.selected);
    this.playerHp = this.stats.maxHp;
    this.potions = this.stats.potions;
    this.dashesLeft = this.stats.maxDashes;
    this.dashTimer = 0;
    this.dashCooldown = 0;
    this.iframes = 0;
    this.slashTimer = 0;
    this.slashCooldown = 0;
    this.potionChannel = 0;
    this.projectiles = [];
    this.endingTimer = -1;
    if (msg) this.say(msg, 6);
  }

  private startFight(): void {
    this.lockedLoadout = [...this.selected];
    this.stats = applyLoadout(this.lockedLoadout);
    this.player = { ...this.freshPlayer(), x: 170 };
    this.playerHp = this.stats.maxHp;
    this.potions = this.stats.potions;
    this.dashesLeft = this.stats.maxDashes;
    this.dashTimer = 0;
    this.dashCooldown = 0;
    this.doubleJumpUsed = false;
    this.boss = this.freshBoss();
    this.bossMaxHp = BOSS_MAX_HP;
    this.bossHp = this.bossMaxHp;
    this.phase2 = false;
    this.phase3 = false;
    this.bossState = "intro";
    this.bossTimer = 1.5;
    this.decisionTimer = 0.8;
    this.projectiles = [];
    this.habits = emptyHabits(this.lockedLoadout);
    this.actionLogger = new ActionLogger(this.attempts + 1);
    this.fightTime = 0;
    this.predictionSampleTimer = 0;
    this.endingTimer = -1;
    this.screen = "fight";
    sounds.play("door");
    this.setTaunt(tauntFor(this.lastHabits, this.generation), 3);
    this.say(`Generation ${this.generation} — The Shadow. Good luck.`, 3);
  }

  private setTaunt(text: string, seconds = 2.6): void {
    this.taunt = text;
    this.tauntTimer = seconds;
  }

  // ---- update ---------------------------------------------------------------

  private update(dt: number): void {
    this.time += dt;
    this.messageTimer = Math.max(0, this.messageTimer - dt);
    this.shake = Math.max(0, this.shake - dt * 26);
    this.dummyFlash = Math.max(0, this.dummyFlash - dt);
    this.updateParticles(dt);

    if (this.screen === "learning") {
      if (this.pressed.has("enter") || this.pressed.has("f") || this.clickQueue.length > 0) {
        this.resetToPrep("Choose 3 power-ups for the next attempt — change your loadout if it learned yours.");
      }
      return;
    }

    if (this.pressed.has("r") && this.screen === "fight" && this.endingTimer < 0) {
      this.actionLogger = null;
      this.resetToPrep("Attempt abandoned. The boss learned nothing from that.");
      return;
    }

    this.updatePlayer(dt);
    if (this.screen === "prep") this.updatePrep();
    if (this.screen === "fight") this.updateFight(dt);
  }

  private updatePrep(): void {
    // Click pedestals / door.
    for (const click of this.clickQueue) {
      let handled = false;
      this.pedestalX.forEach((px, i) => {
        const power = POWER_UPS[i];
        if (power && Math.abs(click.x - px) < 42 && click.y > FLOOR_Y - 130 && click.y < FLOOR_Y + 10) {
          this.togglePedestal(power.id);
          handled = true;
        }
      });
      if (!handled && click.x > this.doorX - 10 && click.x < this.doorX + 80 && click.y > FLOOR_Y - 150) {
        this.tryDoor();
      }
    }
    if (this.pressed.has("f")) {
      const near = this.nearestPedestal();
      if (near) this.togglePedestal(near);
      else if (Math.abs(centerX(this.player) - (this.doorX + 35)) < 70) this.tryDoor();
    }
    // Keep the preview stats in sync with the current selection.
    this.stats = applyLoadout(this.selected);
    this.playerHp = this.stats.maxHp;
    this.dashesLeft = Math.max(this.dashesLeft, 0);
    if (this.player.grounded) this.dashesLeft = this.stats.maxDashes;
  }

  private nearestPedestal(): PowerUpId | null {
    let best: PowerUpId | null = null;
    let bestDist = 62;
    this.pedestalX.forEach((px, i) => {
      const power = POWER_UPS[i];
      const d = Math.abs(centerX(this.player) - px);
      if (power && d < bestDist) { bestDist = d; best = power.id; }
    });
    return best;
  }

  private togglePedestal(id: PowerUpId): void {
    const before = this.selected.length;
    this.selected = togglePowerUp(this.selected, id);
    const power = POWER_UPS.find((p) => p.id === id);
    if (this.selected.length === before && !this.selected.includes(id)) {
      this.say("You already carry 3 power-ups. Deselect one first (F / click).");
    } else if (power) {
      this.say(
        this.selected.includes(id)
          ? `${power.name} chosen (${this.selected.length}/3).`
          : `${power.name} put back (${this.selected.length}/3).`,
        2,
      );
    }
  }

  private tryDoor(): void {
    if (!isValidLoadout(this.selected)) {
      this.say(`The door needs exactly 3 power-ups chosen — you have ${this.selected.length}.`);
      this.shake = Math.max(this.shake, 3);
      return;
    }
    this.startFight();
  }

  private updatePlayer(dt: number): void {
    const p = this.player;
    const inFight = this.screen === "fight";
    if (inFight && this.endingTimer < 0) this.fightTime += dt;
    const dead = inFight && this.playerHp <= 0;
    this.iframes = Math.max(0, this.iframes - dt);
    this.slashCooldown = Math.max(0, this.slashCooldown - dt);
    this.slashTimer = Math.max(0, this.slashTimer - dt);
    this.playerFlash = Math.max(0, this.playerFlash - dt);

    const left = this.keys.has("a");
    const right = this.keys.has("d");
    const moveDir = dead ? 0 : (right ? 1 : 0) - (left ? 1 : 0);

    // Potion channel (0.5s, interruptible by damage).
    if (this.potionChannel > 0) {
      this.potionChannel -= dt;
      this.potionElapsed += dt;
      if (this.potionChannel <= 0) {
        const heal = Math.round(this.stats.maxHp * 0.2);
        this.playerHp = Math.min(this.stats.maxHp, this.playerHp + heal);
        if (inFight) this.habits.potionsCompleted += 1;
        this.spawnText(centerX(p), p.y - 14, `+${heal}`, "#7ee787");
      }
    } else if (!dead && this.pressed.has("q")) {
      if (!inFight) this.say("Save potions for the fight — 3 per attempt, healing 20% HP.");
      else if (this.potions <= 0) this.say("No potions left this attempt.");
      else if (this.playerHp >= this.stats.maxHp) this.say("Already at full HP.");
      else {
        this.potions -= 1;
        sounds.play("potion");
        this.recordPlayerAction("potion");
        this.potionChannel = 0.5;
        this.potionElapsed = 0;
        this.habits.potionsAttempted += 1;
        const dist = Math.abs(centerX(this.boss) - centerX(p));
        const n = this.habits.potionsAttempted;
        this.habits.avgPotionDistance += (dist - this.habits.avgPotionDistance) / n;
        // Does the boss decide to punish this heal?
        this.willPunishHeal = Math.random() < 0.25 + this.genome.healPunish * 0.7;
        this.healReactionTimer = 0.45 - this.genome.healPunish * 0.35;
      }
    }

    // Dash.
    this.prevDashTimer = this.dashTimer;
    if (!dead && this.pressed.has("shift") && this.dashesLeft > 0 && this.dashTimer <= 0 && this.dashCooldown <= 0) {
      this.dashDir = (moveDir !== 0 ? moveDir : p.facing) as 1 | -1;
      p.facing = this.dashDir;
      this.dashTimer = 0.16;
      this.dashCooldown = 0.16 + 0.1; // dash duration + 0.1s cooldown between dashes
      this.iframes = Math.max(this.iframes, 0.24);
      this.dashesLeft -= 1;
      sounds.play("dash");
      if (inFight) {
        this.recordPlayerAction(this.dashDir === 1 ? "dashRight" : "dashLeft");
        const h = this.habits;
        h.dashes += 1;
        const toward = Math.sign(centerX(this.boss) - centerX(p)) === this.dashDir;
        if (toward) h.dashesTowardBoss += 1; else h.dashesAwayFromBoss += 1;
        if (this.bossState === "telegraph") h.dashesDuringTelegraph += 1;
        if (this.bossMove === "feint" && (this.bossState === "telegraph" || this.feintStage === 1)) {
          h.dashedOnFeint += 1;
        }
      }
    }
    this.dashTimer = Math.max(0, this.dashTimer - dt);
    this.dashCooldown = Math.max(0, this.dashCooldown - dt);

    // Jump / double jump.
    if (!dead && this.pressed.has("w")) {
      if (p.grounded) {
        p.vy = -645;
        p.grounded = false;
        if (inFight) {
          this.habits.jumps += 1;
          this.recordPlayerAction("jump");
        }
      } else if (this.stats.canDoubleJump && !this.doubleJumpUsed) {
        p.vy = -600;
        this.doubleJumpUsed = true;
        if (inFight) {
          this.habits.doubleJumps += 1;
          this.recordPlayerAction("jump");
        }
        this.burst(centerX(p), p.y + p.h, "#9db4ff", 6);
      }
    }

    // Slash.
    const wantsSlash = this.pressed.has("e") || (inFight && this.clickQueue.length > 0) ||
      (!inFight && this.pressed.has("click") && !this.clickHitsPrepUi());
    if (!dead && wantsSlash && this.slashCooldown <= 0) {
      this.slashTimer = 0.14;
      this.slashCooldown = 0.38;
      this.slashHitDone = false;
      sounds.play("slash");
      if (inFight) {
        this.habits.slashes += 1;
        this.recordPlayerAction("slash");
        this.maybeBossDodgeSlash();
      }
    }
    if (this.slashTimer > 0 && !this.slashHitDone) this.checkSlashHit();

    // Horizontal movement.
    if (this.dashTimer > 0) {
      p.vx = this.dashDir * 745;
      p.vy = 0;
    } else {
      const speed = this.potionChannel > 0 ? 90 : 285;
      p.vx = moveDir * speed;
      if (moveDir !== 0) p.facing = moveDir as 1 | -1;
      p.vy += GRAVITY * dt;
    }
    if (p.grounded && moveDir !== 0) this.runCycle += dt * 11;
    this.integrate(p, dt, inFight);
    if (p.grounded) {
      this.dashesLeft = this.stats.maxDashes;
      this.doubleJumpUsed = false;
    }

    if (inFight && this.endingTimer < 0) {
      const h = this.habits;
      h.durationSec += dt;
      if (p.grounded) h.groundTimeSec += dt; else h.airTimeSec += dt;
      this.sampleTimer -= dt;
      if (this.sampleTimer <= 0) {
        this.sampleTimer = 0.1;
        sampleDistance(h, Math.abs(centerX(this.boss) - centerX(p)));
      }
      // Move-prediction logging: snapshot every 0.2s, labelled by the
      // next action within 0.35s (or "none" when the window expires).
      if (this.actionLogger) {
        this.actionLogger.tick(this.fightTime);
        this.predictionSampleTimer -= dt;
        if (this.predictionSampleTimer <= 0) {
          this.predictionSampleTimer = SAMPLE_INTERVAL_SEC;
          this.actionLogger.snapshot(this.currentFeatures(), this.fightTime);
        }
      }
    }
  }

  private clickHitsPrepUi(): boolean {
    return this.clickQueue.some(
      (c) => (c.y > FLOOR_Y - 130 && this.pedestalX.some((px) => Math.abs(c.x - px) < 42)) ||
        (c.x > this.doorX - 10 && c.y > FLOOR_Y - 150),
    );
  }

  private integrate(b: Body, dt: number, usePlatforms: boolean): void {
    const prevBottom = b.y + b.h;
    b.x = clamp(b.x + b.vx * dt, 8, VIEW_W - b.w - 8);
    b.y += b.vy * dt;
    const wasGrounded = b.grounded;
    b.grounded = false;
    if (b.vy >= 0) {
      if (usePlatforms) {
        for (const plat of ARENA_PLATFORMS) {
          const bottom = b.y + b.h;
          if (prevBottom <= plat.y + 2 && bottom >= plat.y &&
              b.x + b.w > plat.x + 4 && b.x < plat.x + plat.w - 4) {
            b.y = plat.y - b.h;
            b.vy = 0;
            b.grounded = true;
          }
        }
      }
      if (b.y + b.h >= FLOOR_Y) {
        b.y = FLOOR_Y - b.h;
        b.vy = 0;
        b.grounded = true;
      }
    }
    if (b.grounded && !wasGrounded && b === this.boss && this.bossMove === "aerialSlam" &&
        this.bossState === "attack" && !this.slamLanded) {
      this.onSlamLand();
    }
  }

  private checkSlashHit(): void {
    const p = this.player;
    const range = this.stats.slashRange;
    const hitBox: Body = {
      x: p.facing === 1 ? p.x + p.w - 6 : p.x - range + 6,
      y: p.y - 12, w: range, h: p.h + 24,
      vx: 0, vy: 0, facing: p.facing, grounded: false,
    };
    if (this.screen === "prep") {
      if (overlap(hitBox, this.dummy)) {
        this.slashHitDone = true;
        this.dummyFlash = 0.18;
        this.spawnText(centerX(this.dummy), this.dummy.y - 12,
          `${Math.round(this.stats.slashDamage)}`, "#ffd479");
        this.burst(centerX(this.dummy), centerY(this.dummy), "#c9a86a", 5);
      }
      return;
    }
    if (this.bossState !== "dead" && overlap(hitBox, this.boss)) {
      this.slashHitDone = true;
      this.habits.slashHits += 1;
      this.damageBoss(this.stats.slashDamage);
    }
  }

  private damageBoss(amount: number): void {
    if (this.bossState === "dead" || this.endingTimer >= 0) return;
    this.bossHp -= amount;
    this.bossFlash = 0.12;
    this.habits.damageToBoss += amount;
    this.spawnText(centerX(this.boss), this.boss.y - 14, `${Math.round(amount)}`, "#ffffff");
    this.burst(centerX(this.boss), centerY(this.boss), "#e8e8ff", 5);
    const derived = bossDerivedStats(this.genome, this.phase2, this.generation);
    const triggersPhase2 = !this.phase2 && this.bossHp > 0 &&
      this.bossHp <= this.bossMaxHp * derived.phase2Threshold;
    if (!triggersPhase2 && this.bossHp > 0) sounds.play("hitBoss");
    if (!this.phase2 && this.bossHp > 0 &&
        this.bossHp <= this.bossMaxHp * derived.phase2Threshold) {
      this.phase2 = true;
      this.bossState = "recover";
      this.bossTimer = 0.7;
      this.boss.vx = 0;
      this.setTaunt("Enough. Now I stop holding back.", 2.6);
      this.shake = Math.max(this.shake, 6);
      this.burst(centerX(this.boss), centerY(this.boss), "#ff5a5a", 26);
      sounds.play("phase2");
    }
    if (!this.phase3 && this.bossHp > 0 &&
        behavioralAscension(this.generation).phase3 &&
        this.bossHp <= this.bossMaxHp * 0.25) {
      this.phase3 = true;
      this.phase2 = true;
      this.bossState = "recover";
      this.bossTimer = 0.7;
      this.boss.vx = 0;
      this.setTaunt("I have learned everything. Now I improvise.", 2.8);
      this.shake = Math.max(this.shake, 8);
      this.burst(centerX(this.boss), centerY(this.boss), "#c9a7ff", 34);
      sounds.play("phase2", { rate: 0.8 });
    }
    if (this.bossHp <= 0) {
      this.bossHp = 0;
      this.bossState = "dead";
      this.playerWonAttempt = true;
      this.habits.playerWon = true;
      this.endingTimer = 1.4;
      this.burst(centerX(this.boss), centerY(this.boss), "#ffffff", 40);
      this.say("The Shadow falls… but it was taking notes.", 3);
      sounds.play("phase2", { rate: 0.65, volumeScale: 1.1 }); // boss death boom
    }
  }

  private damagePlayer(rawAmount: number, move: BossMoveId): boolean {
    if (this.screen !== "fight" || this.endingTimer >= 0) return false;
    if (this.iframes > 0 || this.dashTimer > 0 || this.playerHp <= 0) return false;
    const amount = Math.round(rawAmount * bossDerivedStats(this.genome, this.phase2, this.generation).damageMultiplier);
    this.playerHp -= amount;
    this.playerFlash = 0.25;
    this.iframes = 0.75;
    this.shake = Math.max(this.shake, 5);
    const away = centerX(this.player) < centerX(this.boss) ? -1 : 1;
    this.player.vx = away * 240;
    this.player.vy = Math.min(this.player.vy, -170);
    if (this.potionChannel > 0) {
      this.potionChannel = 0;
      this.habits.potionsInterrupted += 1;
      this.spawnText(centerX(this.player), this.player.y - 26, "Interrupted!", "#ff9d9d");
    }
    const h = this.habits;
    h.totalDamageToPlayer += amount;
    if (this.phase2) h.phase2DamageToPlayer += amount;
    h.damageTakenByMove[move] = (h.damageTakenByMove[move] ?? 0) + amount;
    this.spawnText(centerX(this.player), this.player.y - 14, `-${amount}`, "#ff7b7b");
    this.burst(centerX(this.player), centerY(this.player), "#ff7b7b", 8);
    if (this.playerHp <= 0) {
      this.playerHp = 0;
      h.causeOfDeath = move;
      this.playerWonAttempt = false;
      this.endingTimer = 1.4;
      this.setTaunt("I will remember how you died.", 2.4);
      sounds.play("hurt", { rate: 0.6, volumeScale: 1.15 }); // player death
    } else {
      sounds.play("hurt");
    }
    return true;
  }

  private updateFight(dt: number): void {
    this.bossFlash = Math.max(0, this.bossFlash - dt);
    this.tauntTimer = Math.max(0, this.tauntTimer - dt);
    this.updateProjectiles(dt);

    if (this.endingTimer >= 0) {
      this.endingTimer -= dt;
      if (this.bossState !== "dead") this.integrate(this.boss, dt, true);
      if (this.endingTimer < 0) this.finishAttempt();
      return;
    }
    this.updateBoss(dt);
  }

  private finishAttempt(): void {
    this.attempts += 1;
    if (this.playerWonAttempt) this.wins += 1;
    const observations = summarizeHabits(this.habits);
    const result = evolveGenome(this.genome, this.habits, this.generation);
    this.genome = result.genome;
    this.generation = result.nextGeneration;
    this.lastHabits = this.habits;
    // Move prediction: score baseline + MLP on this attempt (held out,
    // trained only on earlier attempts), then retrain on all data.
    // Training happens here, between attempts — never during a fight.
    this.actionLogger?.discardPending();
    const attemptSamples = this.actionLogger?.samples ?? [];
    this.actionLogger = null;
    const trained = trainAndEvaluate(this.predictionDataset, attemptSamples);
    this.predictionDataset = appendSamples(this.predictionDataset, attemptSamples);
    this.predictionModel = trained.model;
    this.lastPrediction = trained.summary;
    this.savePrediction();
    this.learning = {
      result,
      observations,
      won: this.playerWonAttempt,
      prediction: trained.summary,
    };
    this.save();
    this.screen = "learning";
    this.onStatus(
      this.playerWonAttempt
        ? `You won. Generation ${this.generation} is learning from it.`
        : `You died. Generation ${this.generation} has adapted.`,
    );
  }

  private maybeBossDodgeSlash(): void {
    const dist = Math.abs(centerX(this.boss) - centerX(this.player));
    if (this.bossState === "idle" && dist < 140 &&
        Math.random() < this.genome.dodgePunish * 0.35) {
      const away = centerX(this.boss) < centerX(this.player) ? -1 : 1;
      this.boss.vx = away * 430;
      this.bossState = "recover";
      this.bossTimer = 0.3;
      if (Math.random() < 0.4) this.setTaunt("Predictable.", 1.4);
    }
  }

  private startTelegraph(move: BossMoveId, quick = false): void {
    this.bossMove = move;
    this.bossState = "telegraph";
    this.quickTelegraph = quick;
    const scale = (this.phase2 ? 0.9 : 1) * (quick ? 0.62 : 1) *
      behavioralAscension(this.generation).telegraphScale * (this.phase3 ? 0.85 : 1);
    this.bossTimer = TELEGRAPH_SEC[move] * scale;
    this.telegraphTotal = this.bossTimer;
    this.boss.vx = 0;
    this.attackHitDone = false;
    this.feintStage = 0;
    if (move === "groundEruption") {
      // Zone locks in now (centred on the boss) so it can be escaped.
      this.eruption = groundEruptionZone(centerX(this.boss), VIEW_W, this.phase2);
    }
    if (move === "feint") this.habits.feintsSeen += 1;
    if (move === "healPunish") this.habits.healPunishAttempts += 1;
    if (move === "lunge") this.habits.lungeAttempts += 1;
  }

  private updateBoss(dt: number): void {
    const b = this.boss;
    const p = this.player;
    const derived = bossDerivedStats(this.genome, this.phase2, this.generation);
    const dist = Math.abs(centerX(p) - centerX(b));
    const toPlayer: 1 | -1 = centerX(p) >= centerX(b) ? 1 : -1;

    switch (this.bossState) {
      case "intro": {
        b.vx = 0;
        b.facing = toPlayer;
        this.bossTimer -= dt;
        if (this.bossTimer <= 0) { this.bossState = "idle"; this.decisionTimer = 0.5; }
        break;
      }
      case "idle": {
        b.facing = toPlayer;
        // Heal punish: react while the player is drinking.
        if (this.potionChannel > 0 && this.willPunishHeal) {
          this.healReactionTimer -= dt;
          if (this.healReactionTimer <= 0) {
            this.willPunishHeal = false;
            this.setTaunt("No.", 1.2);
            this.startTelegraph("healPunish");
            break;
          }
        }
        // Dash punish: player just finished a dash nearby.
        if (this.prevDashTimer > 0 && this.dashTimer <= 0 && dist < 230 &&
            Math.random() < this.genome.dodgePunish * 0.8) {
          this.startTelegraph(dist < 130 ? "slashCombo" : "lunge", true);
          break;
        }
        // Spacing: drift toward the gene's preferred distance.
        if (dist > derived.preferredDistance + 24) b.vx = toPlayer * derived.moveSpeed;
        else if (dist < derived.preferredDistance - 36) b.vx = -toPlayer * derived.moveSpeed * 0.8;
        else b.vx = 0;
        this.decisionTimer -= dt;
        if (this.decisionTimer <= 0) {
          const prev = this.lastHabits;
          const move = pickWeighted(
            attackWeights(this.genome, {
              distance: dist,
              playerAirborne: !p.grounded,
              playerHealing: this.potionChannel > 0,
              phase2: this.phase2,
              loadout: this.lockedLoadout,
              playerDashHeavy: this.habits.dashes >= 6 || (prev?.dashes ?? 0) >= 8,
              playerGroundHeavy:
                (this.habits.durationSec > 8 &&
                  this.habits.groundTimeSec / Math.max(1, this.habits.durationSec) > 0.85) ||
                !this.lockedLoadout.includes("doubleJump"),
              predictedAction: this.predictedActionProbs(),
              generation: this.generation,
            }),
            Math.random,
          );
          const asc = behavioralAscension(this.generation);
          if (asc.teleportChance > 0 && dist > 260 && Math.random() < asc.teleportChance) {
            // Behavioral ascension: vanish and reappear behind the player.
            this.burst(centerX(b), centerY(b), "#8a7dff", 18);
            b.x = Math.max(8, Math.min(VIEW_W - b.w - 8, p.x - toPlayer * 120));
            b.y = FLOOR_Y - b.h;
            b.vx = 0; b.vy = 0; b.grounded = true;
            b.facing = centerX(p) >= centerX(b) ? 1 : -1;
            this.burst(centerX(b), centerY(b), "#8a7dff", 18);
            sounds.play("dash", { rate: 0.7 });
            this.setTaunt("Behind you.", 1.4);
            this.startTelegraph("slashCombo", true);
          } else {
            this.startTelegraph(move);
          }
        }
        break;
      }
      case "telegraph": {
        b.vx = 0;
        if (this.bossMove !== "feint") b.facing = toPlayer;
        this.bossTimer -= dt;
        if (this.bossTimer <= 0) this.beginAttack();
        break;
      }
      case "attack": {
        this.updateAttack(dt, toPlayer, dist);
        break;
      }
      case "recover": {
        b.vx *= Math.pow(0.001, dt); // fast decay
        if (Math.abs(b.vx) < 4) b.vx = 0;
        this.bossTimer -= dt;
        if (this.bossTimer <= 0) {
          this.bossState = "idle";
          this.decisionTimer = derived.decisionIntervalSec * (0.75 + Math.random() * 0.5);
        }
        break;
      }
      case "dead":
        b.vx = 0;
        break;
    }

    if (this.bossState !== "attack" || this.bossMove === "aerialSlam") {
      if (!(this.bossState === "attack" && this.bossMove === "aerialSlam" && !b.grounded)) {
        b.vy += GRAVITY * dt;
      }
    } else if (!b.grounded) {
      b.vy += GRAVITY * dt;
    }
    this.integrate(b, dt, true);
  }

  private beginAttack(): void {
    const b = this.boss;
    const p = this.player;
    const toPlayer: 1 | -1 = centerX(p) >= centerX(b) ? 1 : -1;
    b.facing = toPlayer;
    this.bossState = "attack";
    this.attackHitDone = false;
    const derived = bossDerivedStats(this.genome, this.phase2, this.generation);

    switch (this.bossMove) {
      case "slashCombo":
        this.swingIndex = 0;
        this.swingTimer = 0;
        this.swingHitDone = false;
        this.bossTimer = derived.comboSwings * 0.36;
        break;
      case "lunge": {
        const lead = p.vx * 0.22 * derived.aimLeadFactor;
        const dir: 1 | -1 = centerX(p) + lead >= centerX(b) ? 1 : -1;
        b.facing = dir;
        b.vx = dir * 600;
        if (!p.grounded) b.vy = -300;
        this.bossTimer = 0.4;
        break;
      }
      case "sweep":
        this.bossTimer = 0.32;
        break;
      case "projectile":
        this.fireProjectile(MOVE_DAMAGE.projectile, "projectile", 0);
        this.habits.projectileShots += 1;
        this.bossTimer = 0.25;
        break;
      case "feint":
        this.feintStage = 1; // the fake-out pause
        this.feintChainsLeft = behavioralAscension(this.generation).feintChains;
        b.vx = -toPlayer * 210;
        this.bossTimer = 0.34;
        break;
      case "healPunish":
        b.vx = toPlayer * (640 + this.genome.healPunish * 160);
        this.bossTimer = 0.6;
        break;
      case "aerialSlam": {
        const airTime = 0.95;
        const targetX = centerX(p) + p.vx * airTime * derived.aimLeadFactor;
        b.vx = clamp((targetX - centerX(b)) / airTime, -520, 520);
        b.vy = -790;
        b.grounded = false;
        this.slamLanded = false;
        this.bossTimer = 1.6;
        break;
      }
      case "barrage":
        this.barrageFired = 0;
        this.swingTimer = 0;
        this.bossTimer = 0.85;
        break;
      case "groundEruption": {
        b.vx = 0;
        // Behavioral ascension: eruption + simultaneous projectile volley.
        const volley = behavioralAscension(this.generation).volleyCount;
        for (let i = 0; i < volley; i++) {
          this.fireProjectile(MOVE_DAMAGE.projectile, "projectile", (i - (volley - 1) / 2) * 0.16);
          this.habits.projectileShots += 1;
        }
        sounds.play("eruption", { volumeScale: this.phase2 ? 1.15 : 1 });
        this.bossTimer = this.phase2 ? 0.55 : 0.45;
        this.shake = Math.max(this.shake, this.phase2 ? 10 : 7);
        for (let i = 0; i < 16; i++) {
          this.burst(
            this.eruption.x + (this.eruption.w * (i + Math.random())) / 16,
            FLOOR_Y - 4,
            "#6a5acd",
            3,
          );
        }
        break;
      }
    }
  }

  private updateAttack(dt: number, toPlayer: 1 | -1, dist: number): void {
    const b = this.boss;
    const p = this.player;
    this.bossTimer -= dt;

    switch (this.bossMove) {
      case "slashCombo": {
        this.swingTimer -= dt;
        if (this.swingTimer <= 0) {
          // New swing: step in, then the hit lands a beat later.
          b.facing = toPlayer;
          b.vx = toPlayer * 250;
          this.swingTimer = 0.36;
          this.swingHitDone = false;
          this.swingIndex += 1;
          this.habits.comboSwings += 1;
        } else if (this.swingTimer < 0.22) {
          b.vx = 0;
          if (!this.swingHitDone && this.inFrontRange(98) &&
              Math.abs(centerY(p) - centerY(b)) < 78) {
            this.swingHitDone = true;
            if (this.damagePlayer(MOVE_DAMAGE.slashCombo, "slashCombo")) {
              this.habits.comboHits += 1;
            }
          }
        }
        break;
      }
      case "lunge":
      case "healPunish": {
        if (!this.attackHitDone && overlap(this.expanded(b, 16), p)) {
          this.attackHitDone = true;
          const hit = this.damagePlayer(MOVE_DAMAGE[this.bossMove], this.bossMove);
          if (hit && this.bossMove === "lunge") this.habits.lungeHits += 1;
          if (hit && this.bossMove === "healPunish") this.habits.healPunishHits += 1;
        }
        break;
      }
      case "sweep": {
        b.vx = 0;
        // Low, wide arc: jumping (feet well above the boss's feet) avoids it.
        if (!this.attackHitDone && this.bossTimer < 0.24 &&
            dist < 150 && p.y + p.h > b.y + b.h - 58) {
          this.attackHitDone = true;
          this.damagePlayer(MOVE_DAMAGE.sweep, "sweep");
        }
        break;
      }
      case "feint": {
        if (this.feintStage === 1) {
          if (this.bossTimer <= 0 && this.feintChainsLeft > 0 && Math.random() < 0.7) {
            // Chained feint: fake again instead of punishing.
            this.feintChainsLeft -= 1;
            this.habits.feintsSeen += 1;
            b.vx = -toPlayer * 210;
            this.bossTimer = 0.3;
          } else if (this.bossTimer <= 0) {
            this.feintStage = 2;
            b.facing = toPlayer;
            b.vx = toPlayer * 640;
            this.bossTimer = 0.34;
          }
        } else if (!this.attackHitDone &&
            (overlap(this.expanded(b, 18), p) || (dist < 92 && Math.abs(centerY(p) - centerY(b)) < 78))) {
          this.attackHitDone = true;
          if (this.damagePlayer(MOVE_DAMAGE.feint, "feint")) {
            this.habits.feintPunishHits += 1;
            this.setTaunt("You flinched.", 1.6);
          }
        }
        break;
      }
      case "barrage": {
        b.vx = 0;
        this.swingTimer -= dt;
        if (this.barrageFired < 5 && this.swingTimer <= 0) {
          this.swingTimer = 0.14;
          const spread = (this.barrageFired - 2) * 0.13;
          this.fireProjectile(MOVE_DAMAGE.barrage, "barrage", spread);
          this.barrageFired += 1;
        }
        break;
      }
      case "aerialSlam":
        // Landing is handled in integrate() via onSlamLand().
        if (this.slamLanded) this.bossTimer = Math.min(this.bossTimer, 0.05);
        break;
      case "projectile":
        b.vx = 0;
        break;
      case "groundEruption": {
        b.vx = 0;
        // Spikes hit anyone whose feet are inside the zone and below the
        // spike tips: jump (timed), double jump, platform, or dash out.
        const feetY = p.y + p.h;
        const inZone =
          centerX(p) >= this.eruption.x && centerX(p) <= this.eruption.x + this.eruption.w;
        if (!this.attackHitDone && inZone && feetY > FLOOR_Y - this.eruption.height) {
          this.attackHitDone = true;
          this.damagePlayer(
            this.phase2 ? 24 : MOVE_DAMAGE.groundEruption,
            "groundEruption",
          );
        }
        break;
      }
    }

    if (this.bossTimer <= 0 && this.bossState === "attack") {
      const derived = bossDerivedStats(this.genome, this.phase2, this.generation);
      this.bossState = "recover";
      this.bossTimer = Math.max(0.32, 0.72 - this.genome.aggression * 0.3) *
        (this.phase2 ? 0.85 : 1) * (derived.moveSpeed > 0 ? 1 : 1);
      b.vx = 0;
    }
  }

  private expanded(b: Body, pad: number): Body {
    return { ...b, x: b.x - pad, y: b.y - pad / 2, w: b.w + pad * 2, h: b.h + pad };
  }

  private inFrontRange(range: number): boolean {
    const b = this.boss;
    const p = this.player;
    const dx = centerX(p) - centerX(b);
    return Math.sign(dx) === b.facing && Math.abs(dx) < range + p.w / 2;
  }

  private onSlamLand(): void {
    this.slamLanded = true;
    sounds.play("eruption", { rate: 0.72, volumeScale: 0.85 });
    this.shake = Math.max(this.shake, 8);
    this.burst(centerX(this.boss), FLOOR_Y - 4, "#8a8aa3", 22);
    const p = this.player;
    const dist = Math.abs(centerX(p) - centerX(this.boss));
    if (dist < 105 && p.grounded) {
      this.damagePlayer(MOVE_DAMAGE.aerialSlam, "aerialSlam");
    }
  }

  private fireProjectile(damage: number, move: BossMoveId, angleSpread: number): void {
    const b = this.boss;
    const p = this.player;
    const speed = 400;
    const dist = Math.hypot(centerX(p) - centerX(b), centerY(p) - centerY(b));
    const lead = (dist / speed) * this.genome.aimLead;
    const tx = centerX(p) + p.vx * lead;
    const ty = centerY(p) + p.vy * lead * 0.55;
    const angle = Math.atan2(ty - (b.y + 34), tx - centerX(b)) + angleSpread;
    this.projectiles.push({
      x: centerX(b) + b.facing * 30,
      y: b.y + 34,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 9,
      damage,
      move,
    });
  }

  private updateProjectiles(dt: number): void {
    const p = this.player;
    this.projectiles = this.projectiles.filter((proj) => {
      proj.x += proj.vx * dt;
      proj.y += proj.vy * dt;
      if (proj.x < -20 || proj.x > VIEW_W + 20 || proj.y > FLOOR_Y + 6 || proj.y < -30) return false;
      const hit = proj.x > p.x - proj.r && proj.x < p.x + p.w + proj.r &&
        proj.y > p.y - proj.r && proj.y < p.y + p.h + proj.r;
      if (hit) {
        if (this.damagePlayer(proj.damage, proj.move) && proj.move === "projectile") {
          this.habits.projectileHits += 1;
        }
        return this.iframes > 0 && this.dashTimer > 0 ? true : false;
      }
      return true;
    });
  }

  private burst(x: number, y: number, color: string, n: number): void {
    for (let i = 0; i < n; i++) {
      this.particles.push({
        x, y,
        vx: (Math.random() - 0.5) * 320,
        vy: (Math.random() - 0.7) * 320,
        life: 0.35 + Math.random() * 0.4,
        color,
      });
    }
  }

  private spawnText(x: number, y: number, text: string, color: string): void {
    this.particles.push({ x, y, vx: 0, vy: -46, life: 0.8, text, color });
  }

  private updateParticles(dt: number): void {
    this.particles = this.particles.filter((pt) => {
      pt.life -= dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      if (!pt.text) pt.vy += 520 * dt;
      return pt.life > 0;
    });
  }

  // ---- rendering -------------------------------------------------------------

  private render(): void {
    const c = this.ctx;
    c.save();
    if (this.shake > 0) {
      c.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    }
    this.drawBackground();
    if (this.screen === "prep") this.drawPrep();
    if (this.screen === "fight") this.drawFight();
    if (this.screen === "learning") this.drawLearning();
    this.drawParticles();
    c.restore();
    if (this.paused) this.drawPaused();
  }

  private drawBackground(): void {
    const c = this.ctx;
    const grad = c.createLinearGradient(0, 0, 0, VIEW_H);
    grad.addColorStop(0, "#10101c");
    grad.addColorStop(0.7, "#1a1a2b");
    grad.addColorStop(1, "#232336");
    c.fillStyle = grad;
    c.fillRect(0, 0, VIEW_W, VIEW_H);
    const bg = this.image("castleBackground");
    if (bg) {
      // ansimuz Old Dark Castle interior (CC0), 960x304: full width,
      // anchored to the floor; the gradient fills the dark space above.
      // A dark overlay keeps silhouettes and telegraph lines readable
      // against the bright windows.
      c.save();
      c.imageSmoothingEnabled = true;
      c.drawImage(bg, 0, FLOOR_Y - 304, VIEW_W, 304);
      c.restore();
      c.fillStyle = "rgba(7,7,16,0.46)";
      c.fillRect(0, FLOOR_Y - 304, VIEW_W, 304);
      // Soft fade into the darkness above the castle wall.
      const fade = c.createLinearGradient(0, FLOOR_Y - 304, 0, FLOOR_Y - 190);
      fade.addColorStop(0, "rgba(10,10,20,0.85)");
      fade.addColorStop(1, "rgba(10,10,20,0)");
      c.fillStyle = fade;
      c.fillRect(0, FLOOR_Y - 304, VIEW_W, 114);
      // Flickering glow over the background's wall lanterns.
      for (const tx of [92, 572]) {
        const flicker = Math.sin(this.time * 11 + tx) * 0.05;
        const glow = c.createRadialGradient(tx, FLOOR_Y - 166, 4, tx, FLOOR_Y - 166, 86);
        glow.addColorStop(0, `rgba(255,170,70,${0.2 + flicker})`);
        glow.addColorStop(1, "rgba(255,170,70,0)");
        c.fillStyle = glow;
        c.fillRect(tx - 86, FLOOR_Y - 252, 172, 172);
      }
    } else {
      // Fallback greybox dungeon while/if the image is unavailable.
      // Pillars + arches.
      c.fillStyle = "#191927";
      for (let i = 0; i < 6; i++) c.fillRect(40 + i * 170, 60, 54, FLOOR_Y - 60);
      c.fillStyle = "#14141f";
      for (let i = 0; i < 6; i++) c.fillRect(28 + i * 170, 44, 78, 22);
    }
    // Torches (fallback dungeon only; the castle art has its own lanterns).
    for (const tx of bg ? [] : [150, 480, 810]) {
      const flicker = Math.sin(this.time * 11 + tx) * 3;
      const glow = c.createRadialGradient(tx, 168, 4, tx, 168, 92);
      glow.addColorStop(0, "rgba(255,170,70,0.34)");
      glow.addColorStop(1, "rgba(255,170,70,0)");
      c.fillStyle = glow;
      c.fillRect(tx - 92, 76, 184, 184);
      c.fillStyle = "#3a2c1c";
      c.fillRect(tx - 3, 172, 6, 26);
      c.fillStyle = "#ffb84d";
      c.beginPath();
      c.ellipse(tx, 162 + flicker * 0.4, 7, 13 + flicker, 0, 0, Math.PI * 2);
      c.fill();
    }
    // Floor.
    c.fillStyle = "#2b2b3f";
    c.fillRect(0, FLOOR_Y, VIEW_W, VIEW_H - FLOOR_Y);
    c.fillStyle = "#3a3a55";
    c.fillRect(0, FLOOR_Y, VIEW_W, 5);
    c.strokeStyle = "rgba(0,0,0,0.35)";
    for (let x = 0; x < VIEW_W; x += 80) {
      c.beginPath(); c.moveTo(x, FLOOR_Y + 5); c.lineTo(x - 18, VIEW_H); c.stroke();
    }
  }

  private drawPlatforms(): void {
    const c = this.ctx;
    for (const plat of ARENA_PLATFORMS) {
      c.fillStyle = "#33334d";
      c.fillRect(plat.x, plat.y, plat.w, 14);
      c.fillStyle = "#48486e";
      c.fillRect(plat.x, plat.y, plat.w, 4);
      c.fillStyle = "#222235";
      c.fillRect(plat.x + 16, plat.y + 14, 12, 34);
      c.fillRect(plat.x + plat.w - 28, plat.y + 14, 12, 34);
    }
  }

  /**
   * Player knight from Aadi's Nano Banana sprite sheet (sliced + tinted
   * light steel so it reads against the dark dungeon and the black
   * boss). Pose follows game state; falls back to the drawn knight
   * until the image decodes. Returns true if drawn.
   */
  /** Draw one frame of an extracted GIF strip. progress 0..1. */
  private drawStrip(
    id: ImageId, frames: number, progress: number, drawH = 80,
    body: Body = this.player, artFacesLeft = false,
  ): boolean {
    const strip = this.image(id);
    if (!strip) return false;
    const p = body;
    const c = this.ctx;
    const frame = Math.min(frames - 1, Math.max(0, Math.floor(progress * frames)));
    const cellW = strip.naturalWidth / frames;
    const drawW = drawH * (cellW / strip.naturalHeight);
    c.save();
    c.translate(centerX(p), p.y + p.h + 2);
    c.scale(artFacesLeft ? -p.facing : p.facing, 1);
    c.drawImage(strip, frame * cellW, 0, cellW, strip.naturalHeight,
      -drawW / 2, -drawH, drawW, drawH);
    c.restore();
    return true;
  }

  private drawPlayerSprite(): boolean {
    const p = this.player;
    // Animated GIF strips take priority over single poses.
    if (this.playerHp <= 0) {
      const prog = this.endingTimer >= 0 ? clamp(1 - this.endingTimer / 1.4, 0, 1) : 1;
      if (this.drawStrip("playerDeathStrip", 12, prog)) return true;
    } else if (this.playerFlash > 0) {
      if (this.drawStrip("playerHurtStrip", 8, clamp(1 - this.playerFlash / 0.25, 0, 1))) return true;
    } else if (this.slashCooldown > 0.1) {
      if (this.drawStrip("playerSlashStrip", 12, clamp((0.38 - this.slashCooldown) / 0.28, 0, 1))) return true;
    } else if (this.dashTimer > 0) {
      if (this.drawStrip("playerDashStrip", 8, clamp(1 - this.dashTimer / 0.16, 0, 1))) return true;
    } else if (p.grounded && Math.abs(p.vx) <= 20) {
      if (this.drawStrip("playerIdleStrip", 12, (this.time % 2.4) / 2.4)) return true;
    }
    let id: ImageId = "playerIdle";
    if (this.playerHp <= 0) id = "playerKneel";
    else if (this.playerFlash > 0) id = "playerHurt";
    else if (this.slashTimer > 0) {
      id = this.slashTimer > 0.09 ? "playerSlashWindup" : "playerSlashStrike";
    } else if (this.dashTimer > 0) id = "playerDash";
    else if (!p.grounded) id = "playerJump";
    else if (Math.abs(p.vx) > 20) {
      // Animated run cycle extracted from Aadi's GIF (10 frames).
      const strip = this.image("playerRunStrip");
      if (strip) {
        const c = this.ctx;
        const frame = Math.floor(this.time * 12) % 10;
        const cellW = strip.naturalWidth / 10;
        const drawH = 80;
        const drawW = drawH * (cellW / strip.naturalHeight);
        c.save();
        c.translate(centerX(p), p.y + p.h + 2);
        c.scale(p.facing, 1);
        c.drawImage(strip, frame * cellW, 0, cellW, strip.naturalHeight,
          -drawW / 2, -drawH, drawW, drawH);
        c.restore();
        return true;
      }
      id = "playerRun";
    }
    const img = this.image(id);
    if (!img) return false;
    const c = this.ctx;
    const targetH = 74; // sprite height in px (body h=52, art has cloak/horns)
    const scale = targetH / 160; // idle frame height in the sliced sheet
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    const bob = id === "playerIdle"
      ? Math.sin(this.time * 2.4) * 1.2
      : id === "playerRun"
        ? Math.abs(Math.sin(this.runCycle)) * -2.5
        : 0;
    c.save();
    c.translate(centerX(p), p.y + p.h + bob);
    c.scale(p.facing, 1);
    if (this.playerFlash > 0) c.globalAlpha = 0.85;
    c.drawImage(img, -w / 2, -h, w, h);
    c.restore();
    return true;
  }

  /**
   * Boss sprite from Aadi's Nano Banana sheet (pure black, white eyes,
   * facing left in the art). Pose follows boss state/move; telegraph
   * glow and phase-2 flames are drawn by the caller. Falls back to the
   * drawn knight until the image decodes.
   */
  private drawBossSprite(): boolean {
    // Animated GIF strips take priority over single poses.
    const b = this.boss;
    const strip = (id: ImageId, frames: number, prog: number) =>
      this.drawStrip(id, frames, prog, 122, b, true);
    if (this.bossState === "dead") {
      const prog = this.endingTimer >= 0 ? clamp(1 - this.endingTimer / 1.4, 0, 1) : 1;
      if (strip("bossDeathStrip", 12, prog)) return true;
    } else if (this.bossFlash > 0) {
      if (strip("bossHurtStrip", 8, clamp(1 - this.bossFlash / 0.12, 0, 1))) return true;
    } else if (this.bossState === "attack") {
      const prog = clamp(1 - this.bossTimer / 0.6, 0, 1);
      const done =
        this.bossMove === "slashCombo" ? strip("bossSlashStrip", 15, (this.time % 1.08) / 1.08)
        : this.bossMove === "aerialSlam" ? strip("bossLeapStrip", 12, clamp(1 - this.bossTimer / 1.6, 0, 1))
        : this.bossMove === "projectile" || this.bossMove === "barrage" ||
            this.bossMove === "groundEruption" ? strip("bossCastStrip", 10, prog)
        : this.bossMove === "sweep" ? strip("bossSlashStrip", 15, prog)
        : strip("bossLungeStrip", 10, prog);
      if (done) return true;
    } else if (this.bossState === "idle" && Math.abs(b.vx) > 15) {
      if (strip("bossWalkStrip", 10, (this.time % 1) / 1)) return true;
    } else if (this.bossState === "idle" || this.bossState === "intro" || this.bossState === "recover") {
      if (strip("bossIdleStrip", 12, (this.time % 2.4) / 2.4)) return true;
    }
    let id: ImageId = this.phase2 || this.phase3 ? "bossEnraged" : "bossIdle";
    if (this.bossFlash > 0) id = "bossHurt";
    else if (this.bossState === "telegraph") {
      id = this.bossMove === "projectile" || this.bossMove === "barrage" ||
        this.bossMove === "groundEruption" ? "bossCast" : "bossEnraged";
    } else if (this.bossState === "attack") {
      id = this.bossMove === "slashCombo" ? "bossSlash"
        : this.bossMove === "sweep" ? "bossSweep"
        : this.bossMove === "aerialSlam" ? "bossLeap"
        : this.bossMove === "projectile" || this.bossMove === "barrage" ||
            this.bossMove === "groundEruption" ? "bossCast"
        : "bossLunge"; // lunge / feint / healPunish
    }
    const img = this.image(id);
    if (!img) return false;
    const c = this.ctx;
    const targetH = 118;
    const scale = targetH / 160; // idle frame height in the sliced sheet
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    c.save();
    c.translate(centerX(b), b.y + b.h);
    c.scale(-b.facing, 1); // art faces left
    if (this.bossState === "telegraph") {
      c.fillStyle = "rgba(255,60,60,0.14)";
      c.beginPath(); c.ellipse(0, -52, 62, 56, 0, 0, Math.PI * 2); c.fill();
    }
    if (this.phase3) {
      c.strokeStyle = "rgba(190,120,255,0.7)";
      c.lineWidth = 2;
      c.beginPath();
      c.ellipse(0, -54, 52 + Math.sin(this.time * 9) * 4, 58, 0, 0, Math.PI * 2);
      c.stroke();
    }
    c.drawImage(img, -w / 2, -h, w, h);
    c.restore();
    return true;
  }

  private drawKnight(b: Body, opts: {
    body: string; eyes: string; sword: string; boss?: boolean;
    slashProgress: number; flash: boolean; telegraph?: boolean; phase2?: boolean;
    swordLen?: number;
  }): void {
    const c = this.ctx;
    const cx = centerX(b);
    const feet = b.y + b.h;
    const scale = opts.boss ? 1.5 : 1;
    c.save();
    c.translate(cx, feet);
    c.scale(b.facing * scale, scale);
    if (opts.telegraph) {
      c.fillStyle = "rgba(255,60,60,0.16)";
      c.beginPath(); c.ellipse(0, -28, 40, 36, 0, 0, Math.PI * 2); c.fill();
    }
    if (opts.phase2) {
      c.strokeStyle = "rgba(255,70,70,0.65)";
      c.lineWidth = 2;
      c.beginPath(); c.ellipse(0, -28, 30 + Math.sin(this.time * 7) * 3, 34, 0, 0, Math.PI * 2); c.stroke();
    }
    const bodyColor = opts.flash ? "#ffffff" : opts.body;
    // Cape / cloak.
    c.fillStyle = bodyColor;
    c.beginPath();
    c.moveTo(-6, -46);
    c.lineTo(-20 - Math.sin(this.time * 3) * 2, -2);
    c.lineTo(12, -2);
    c.lineTo(8, -46);
    c.closePath();
    c.fill();
    // Legs (simple run cycle).
    c.strokeStyle = bodyColor;
    c.lineWidth = 5;
    c.lineCap = "round";
    const legSwing = b.grounded && Math.abs(b.vx) > 20 ? Math.sin(this.runCycle) * 8 : 3;
    c.beginPath(); c.moveTo(-2, -16); c.lineTo(-2 + legSwing, 0); c.stroke();
    c.beginPath(); c.moveTo(4, -16); c.lineTo(4 - legSwing, 0); c.stroke();
    // Torso + head.
    c.fillStyle = bodyColor;
    c.fillRect(-8, -48, 17, 34);
    c.beginPath(); c.arc(1, -55, 10, 0, Math.PI * 2); c.fill();
    if (opts.boss) {
      // Horned crown.
      c.beginPath();
      c.moveTo(-8, -62); c.lineTo(-13, -76); c.lineTo(-3, -66);
      c.lineTo(2, -79); c.lineTo(6, -66); c.lineTo(13, -75); c.lineTo(10, -61);
      c.closePath(); c.fill();
    }
    // Eyes.
    c.fillStyle = opts.phase2 ? "#ff4444" : opts.eyes;
    c.fillRect(4, -57, 5, 2.6);
    // Sword arm: rests back, sweeps forward during a slash / telegraph wind-up.
    const windUp = opts.telegraph ? -2.2 : -0.5;
    const angle = opts.slashProgress > 0
      ? -2.2 + opts.slashProgress * 2.9
      : windUp + Math.sin(this.time * 2.2) * 0.06;
    const handX = 8;
    const handY = -38;
    const swordLen = opts.swordLen ?? (opts.boss ? 46 : 38);
    c.strokeStyle = bodyColor;
    c.lineWidth = 5;
    c.beginPath(); c.moveTo(4, -42); c.lineTo(handX, handY); c.stroke();
    c.strokeStyle = opts.sword;
    c.lineWidth = 3.4;
    c.beginPath();
    c.moveTo(handX, handY);
    c.lineTo(handX + Math.cos(angle) * swordLen, handY + Math.sin(angle) * swordLen);
    c.stroke();
    c.restore();
  }

  private drawPlayer(): void {
    const blink = this.iframes > 0 && this.dashTimer <= 0 && Math.floor(this.time * 16) % 2 === 0;
    if (blink && this.playerHp > 0) this.ctx.globalAlpha = 0.45;
    const slashProgress = this.slashTimer > 0 ? 1 - this.slashTimer / 0.14 : 0;
    if (!this.drawPlayerSprite()) {
      this.drawKnight(this.player, {
        body: "#cfd6e8", eyes: "#10101c", sword: "#f2f5ff",
        slashProgress, flash: this.playerFlash > 0,
        // Sword visual grows with Long Blade (+40% range) to match the hitbox.
        swordLen: 38 * (this.stats.slashRange / 58),
      });
    }
    this.ctx.globalAlpha = 1;
    // Slash swoosh (Kenney Particle Pack), scaled with blade range.
    if (this.slashTimer > 0) {
      const p = this.player;
      const size = 118 * (this.stats.slashRange / 58);
      this.drawEffect(
        "slashEffect",
        centerX(p) + p.facing * (this.stats.slashRange * 0.55),
        centerY(p) - 4,
        size,
        Math.sin(slashProgress * Math.PI) * 0.85,
        (slashProgress - 0.5) * 0.8 * p.facing,
        p.facing === -1,
      );
    }
    if (this.potionChannel > 0) {
      const c = this.ctx;
      c.fillStyle = "#7ee787";
      c.fillRect(centerX(this.player) - 18, this.player.y - 18, 36 * (this.potionElapsed / 0.5), 5);
      c.strokeStyle = "rgba(255,255,255,0.6)";
      c.strokeRect(centerX(this.player) - 18, this.player.y - 18, 36, 5);
    }
  }

  private drawPrep(): void {
    const c = this.ctx;
    c.textAlign = "center";
    c.fillStyle = "#e8e8f4";
    c.font = "bold 25px system-ui, sans-serif";
    c.fillText("Prep Room", VIEW_W / 2, 52);
    c.font = "15px system-ui, sans-serif";
    c.fillStyle = "#b9b9d4";
    c.fillText(
      `Generation ${this.generation} waits beyond the door · Wins ${this.wins} · Attempts ${this.attempts}`,
      VIEW_W / 2, 76,
    );
    c.fillText("Walk to a pedestal and press F (or click it). Choose exactly 3, then take the door.", VIEW_W / 2, 98);

    // Pedestals.
    this.pedestalX.forEach((px, i) => {
      const power = POWER_UPS[i];
      if (!power) return;
      const chosen = this.selected.includes(power.id);
      const near = this.nearestPedestal() === power.id;
      if (chosen) {
        const glow = c.createRadialGradient(px, FLOOR_Y - 92, 4, px, FLOOR_Y - 92, 66);
        glow.addColorStop(0, "rgba(126,231,135,0.4)");
        glow.addColorStop(1, "rgba(126,231,135,0)");
        c.fillStyle = glow;
        c.fillRect(px - 66, FLOOR_Y - 158, 132, 132);
      }
      c.fillStyle = near ? "#4a4a6e" : "#33334d";
      c.fillRect(px - 26, FLOOR_Y - 52, 52, 52);
      c.fillStyle = "#48486e";
      c.fillRect(px - 32, FLOOR_Y - 60, 64, 10);
      // Floating power-up icon (Kenney Tiny Dungeon pixel art) on a dark
      // disc; unicode glyph fallback until the image decodes.
      const bob = Math.sin(this.time * 2.4 + i) * 4;
      c.fillStyle = "rgba(12,12,24,0.88)";
      c.beginPath(); c.arc(px, FLOOR_Y - 92 + bob, 21, 0, Math.PI * 2); c.fill();
      c.strokeStyle = chosen ? "#7ee787" : "rgba(143,151,184,0.7)";
      c.lineWidth = 2;
      c.stroke();
      if (!this.drawIcon(POWER_UP_ICONS[power.id], px, FLOOR_Y - 92 + bob, 36)) {
        c.fillStyle = chosen ? "#7ee787" : "#8f97b8";
        c.font = "bold 15px system-ui, sans-serif";
        c.fillText(["⇈", "⚔", "»", "♥", "↔"][i] ?? "?", px, FLOOR_Y - 87 + bob);
      }
      c.fillStyle = chosen ? "#7ee787" : "#d7d7ea";
      c.font = "bold 13.5px system-ui, sans-serif";
      c.fillText(power.name, px, FLOOR_Y - 124 + bob * 0.4);
      c.font = "12px system-ui, sans-serif";
      c.fillStyle = "#a9a9c4";
      c.fillText(power.short, px, FLOOR_Y + 24);
      if (chosen) {
        c.fillStyle = "#7ee787";
        c.font = "bold 14px system-ui, sans-serif";
        c.fillText("✓ chosen", px, FLOOR_Y - 142 + bob * 0.4);
      } else if (near) {
        c.fillStyle = "#ffffff";
        c.font = "bold 13px system-ui, sans-serif";
        c.fillText("F / click", px, FLOOR_Y - 142);
      }
    });

    // Training dummy.
    const d = this.dummy;
    c.fillStyle = this.dummyFlash > 0 ? "#ffe1a8" : "#8a6f45";
    c.fillRect(centerX(d) - 4, d.y + 18, 8, 46);
    c.fillRect(d.x, d.y + 22, d.w, 9);
    c.beginPath(); c.arc(centerX(d), d.y + 10, 11, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#a9a9c4";
    c.font = "12px system-ui, sans-serif";
    c.fillText("dummy", centerX(d), FLOOR_Y + 24);

    // Door.
    const ready = isValidLoadout(this.selected);
    c.fillStyle = ready ? "#1d3a28" : "#22222f";
    c.fillRect(this.doorX, FLOOR_Y - 142, 72, 142);
    c.strokeStyle = ready ? "#7ee787" : "#55556e";
    c.lineWidth = 3;
    c.strokeRect(this.doorX, FLOOR_Y - 142, 72, 142);
    if (ready) {
      c.fillStyle = "rgba(126,231,135,0.18)";
      c.fillRect(this.doorX + 6, FLOOR_Y - 136, 60, 136);
    }
    // Pixel door icon near the top of the doorway.
    this.drawIcon("iconDoor", this.doorX + 36, FLOOR_Y - 108, 40);
    c.fillStyle = ready ? "#7ee787" : "#8f8fb0";
    c.font = "bold 15px system-ui, sans-serif";
    c.fillText("ARENA", this.doorX + 36, FLOOR_Y - 156);
    c.font = "13px system-ui, sans-serif";
    c.fillText(ready ? "F / click →" : `${this.selected.length}/3 chosen`, this.doorX + 36, FLOOR_Y + 24);

    this.drawPlayer();
    this.drawHud(false);
    this.drawMessage();
  }

  private drawFight(): void {
    const c = this.ctx;
    this.drawPlatforms();

    // Telegraph: a red line extends toward the attack's max reach as the
    // wind-up progresses — when the line reaches full length, the boss
    // attacks. A faint full-length guide shows where "full" is.
    if (this.bossState === "telegraph") {
      const b = this.boss;
      const progress = clamp(1 - this.bossTimer / Math.max(0.01, this.telegraphTotal), 0, 1);
      const bx = centerX(b);
      const by = centerY(b);
      // Extending line from (x,y) in direction dir, up to maxLen.
      const extendLine = (x: number, y: number, dir: number, maxLen: number, width = 5) => {
        c.strokeStyle = "rgba(255,70,70,0.18)";
        c.lineWidth = 2;
        c.beginPath(); c.moveTo(x, y); c.lineTo(x + dir * maxLen, y); c.stroke();
        c.strokeStyle = "#ff4040";
        c.lineWidth = width;
        c.lineCap = "round";
        c.beginPath(); c.moveTo(x, y); c.lineTo(x + dir * maxLen * progress, y); c.stroke();
        // Bright tip = how far the wind-up has charged.
        c.fillStyle = "#ffd2d2";
        c.beginPath(); c.arc(x + dir * maxLen * progress, y, width * 0.9, 0, Math.PI * 2); c.fill();
      };
      // Extending line at an angle (projectiles / barrage / slam aim).
      const extendRay = (x: number, y: number, angle: number, maxLen: number, width = 4) => {
        c.strokeStyle = "rgba(255,70,70,0.16)";
        c.lineWidth = 2;
        c.setLineDash([6, 7]);
        c.beginPath(); c.moveTo(x, y);
        c.lineTo(x + Math.cos(angle) * maxLen, y + Math.sin(angle) * maxLen); c.stroke();
        c.setLineDash([]);
        c.strokeStyle = "#ff4040";
        c.lineWidth = width;
        c.lineCap = "round";
        c.beginPath(); c.moveTo(x, y);
        c.lineTo(x + Math.cos(angle) * maxLen * progress, y + Math.sin(angle) * maxLen * progress);
        c.stroke();
        c.fillStyle = "#ffd2d2";
        c.beginPath();
        c.arc(x + Math.cos(angle) * maxLen * progress, y + Math.sin(angle) * maxLen * progress,
          width * 0.9, 0, Math.PI * 2);
        c.fill();
      };

      switch (this.bossMove) {
        case "sweep":
          // Ground line extends to sweep reach.
          extendLine(bx, FLOOR_Y - 8, b.facing, 150, 6);
          break;
        case "lunge":
        case "healPunish":
          // Charge line extends in the facing direction.
          extendLine(bx, by, b.facing, 330, 6);
          break;
        case "slashCombo":
        case "feint": {
          // Arc sweeps around to full swing angle as the wind-up charges.
          const startAngle = b.facing === 1 ? -1.1 : Math.PI + 1.1;
          const sweepAngle = (b.facing === 1 ? 1 : -1) * 2.2;
          c.strokeStyle = "rgba(255,70,70,0.18)";
          c.lineWidth = 2;
          c.beginPath(); c.arc(bx, by, 102, startAngle, startAngle + sweepAngle, b.facing !== 1); c.stroke();
          c.strokeStyle = "#ff4040";
          c.lineWidth = 5;
          c.lineCap = "round";
          c.beginPath();
          c.arc(bx, by, 102, startAngle, startAngle + sweepAngle * progress, b.facing !== 1);
          c.stroke();
          const tipAngle = startAngle + sweepAngle * progress;
          c.fillStyle = "#ffd2d2";
          c.beginPath();
          c.arc(bx + Math.cos(tipAngle) * 102, by + Math.sin(tipAngle) * 102, 5, 0, Math.PI * 2);
          c.fill();
          break;
        }
        case "projectile": {
          const angle = Math.atan2(centerY(this.player) - (b.y + 34), centerX(this.player) - bx);
          const dist = Math.hypot(centerX(this.player) - bx, centerY(this.player) - (b.y + 34));
          extendRay(bx + b.facing * 30, b.y + 34, angle, Math.max(120, dist), 4);
          break;
        }
        case "barrage": {
          const baseAngle = Math.atan2(centerY(this.player) - (b.y + 34), centerX(this.player) - bx);
          for (const spread of [-0.26, 0, 0.26]) {
            extendRay(bx + b.facing * 30, b.y + 34, baseAngle + spread, 340, 3.5);
          }
          break;
        }
        case "aerialSlam": {
          // Aim line extends toward the player; ring fills at their feet.
          const angle = Math.atan2(centerY(this.player) - by, centerX(this.player) - bx);
          const dist = Math.hypot(centerX(this.player) - bx, centerY(this.player) - by);
          extendRay(bx, by, angle, Math.max(140, dist), 5);
          c.strokeStyle = "rgba(255,70,70,0.5)";
          c.lineWidth = 2;
          c.beginPath();
          c.ellipse(centerX(this.player), FLOOR_Y - 3, 105, 12, 0, 0, Math.PI * 2);
          c.stroke();
          c.fillStyle = "rgba(255,60,60,0.28)";
          c.beginPath();
          c.ellipse(centerX(this.player), FLOOR_Y - 3, 105 * progress, 12 * progress, 0, 0, Math.PI * 2);
          c.fill();
          break;
        }
        case "groundEruption": {
          // Red line spreads along the floor from the boss to both zone
          // edges; when it reaches the edges, the spikes erupt.
          const left = this.eruption.x;
          const right = this.eruption.x + this.eruption.w;
          c.strokeStyle = "rgba(255,70,70,0.2)";
          c.lineWidth = 2;
          c.setLineDash([8, 6]);
          c.strokeRect(left, FLOOR_Y - this.eruption.height, this.eruption.w, this.eruption.height);
          c.setLineDash([]);
          extendLine(bx, FLOOR_Y - 6, -1, bx - left, 6);
          extendLine(bx, FLOOR_Y - 6, 1, right - bx, 6);
          // Cracks appear where the line has already reached.
          c.strokeStyle = "rgba(255,120,120,0.85)";
          c.lineWidth = 2;
          for (let i = 0; i < 12; i++) {
            const cx = left + (this.eruption.w * (i + 0.5)) / 12;
            if (Math.abs(cx - bx) > Math.max(bx - left, right - bx) * progress) continue;
            c.beginPath();
            c.moveTo(cx - 14, FLOOR_Y - 2);
            c.lineTo(cx, FLOOR_Y - 10 - (i % 3) * 4);
            c.lineTo(cx + 14, FLOOR_Y - 2);
            c.stroke();
          }
          break;
        }
      }
    }
    // Aerial slam landing marker while airborne: outline ring + drop line.
    if (this.bossState === "attack" && this.bossMove === "aerialSlam" && !this.boss.grounded) {
      const b = this.boss;
      c.strokeStyle = "rgba(255,80,80,0.8)";
      c.lineWidth = 2.5;
      c.beginPath();
      c.ellipse(centerX(b), FLOOR_Y - 3, 105, 12, 0, 0, Math.PI * 2);
      c.stroke();
      c.strokeStyle = "rgba(255,80,80,0.45)";
      c.setLineDash([5, 6]);
      c.beginPath(); c.moveTo(centerX(b), b.y + b.h); c.lineTo(centerX(b), FLOOR_Y); c.stroke();
      c.setLineDash([]);
    }
    // Sweep arc while active.
    if (this.bossState === "attack" && this.bossMove === "sweep") {
      c.strokeStyle = "rgba(255,120,120,0.8)";
      c.lineWidth = 5;
      c.beginPath();
      c.arc(centerX(this.boss), FLOOR_Y - 6, 138,
        this.boss.facing === 1 ? Math.PI : 0, this.boss.facing === 1 ? Math.PI * 1.45 : -Math.PI * 0.45,
        this.boss.facing !== 1);
      c.stroke();
    }

    // Ground eruption spikes while active.
    if (this.bossState === "attack" && this.bossMove === "groundEruption") {
      const total = this.phase2 ? 0.55 : 0.45;
      const progress = clamp(1 - this.bossTimer / total, 0, 1);
      const rise = Math.sin(Math.min(1, progress * 1.6) * Math.PI * 0.5);
      const spikeH = this.eruption.height * rise;
      c.fillStyle = this.phase2 ? "#1a0f2e" : "#14101f";
      c.strokeStyle = this.phase2 ? "rgba(190,120,255,0.9)" : "rgba(140,110,220,0.8)";
      c.lineWidth = 1.5;
      const spikes = 18;
      for (let i = 0; i < spikes; i++) {
        const sx = this.eruption.x + (this.eruption.w * i) / spikes;
        const sw = this.eruption.w / spikes;
        const h = spikeH * (0.75 + ((i * 37) % 10) / 40);
        c.beginPath();
        c.moveTo(sx, FLOOR_Y);
        c.lineTo(sx + sw / 2, FLOOR_Y - h);
        c.lineTo(sx + sw, FLOOR_Y);
        c.closePath();
        c.fill();
        c.stroke();
      }
      c.fillStyle = "rgba(140,90,255,0.25)";
      c.fillRect(this.eruption.x, FLOOR_Y - 6, this.eruption.w, 6);
      // Additive flames licking up between the spikes.
      const flameAlpha = Math.sin(Math.min(1, progress) * Math.PI) * 0.5;
      for (let i = 0; i < 9; i++) {
        const fx = this.eruption.x + (this.eruption.w * (i + 0.5)) / 9;
        const flicker = 0.85 + Math.sin(this.time * 17 + i * 2.3) * 0.15;
        this.drawEffect(
          "flameEffect", fx, FLOOR_Y - spikeH * 0.45,
          spikeH * 1.15 * flicker, flameAlpha,
        );
      }
    }

    // Boss (drawn even when dead, for the death animation).
    {
      // Phase 2: additive flames wreathing the boss (behind the sprite,
      // low alpha so telegraph lines stay readable).
      if (this.phase2) {
        for (let i = -1; i <= 1; i++) {
          const flicker = 0.85 + Math.sin(this.time * 13 + i * 2.1) * 0.18;
          this.drawEffect(
            "flameEffect",
            centerX(this.boss) + i * 26,
            this.boss.y + this.boss.h - 42,
            118 * flicker,
            0.34,
          );
        }
      }
      const bossSlash = this.bossState === "attack" && this.bossMove === "slashCombo"
        ? clamp(1 - this.swingTimer / 0.36, 0, 1)
        : this.bossState === "attack" &&
            (this.bossMove === "lunge" || this.bossMove === "feint" || this.bossMove === "groundEruption")
          ? 0.85 : 0;
      if (!this.drawBossSprite()) {
        this.drawKnight(this.boss, {
          body: "#05050a", eyes: "#ffffff", sword: "#d8d8f0", boss: true,
          slashProgress: bossSlash, flash: this.bossFlash > 0,
          telegraph: this.bossState === "telegraph", phase2: this.phase2,
        });
      }
      // Boss slash swoosh, dimmer than the player's so the two read apart.
      if (this.bossState === "attack" && this.bossMove === "slashCombo" &&
          this.swingTimer < 0.3) {
        const swingProgress = clamp((0.3 - this.swingTimer) / 0.3, 0, 1);
        this.drawEffect(
          "slashEffect",
          centerX(this.boss) + this.boss.facing * 58,
          centerY(this.boss) - 6,
          158,
          Math.sin(swingProgress * Math.PI) * 0.5,
          (swingProgress - 0.5) * 0.8 * this.boss.facing,
          this.boss.facing === -1,
        );
      }
    }

    // Projectiles.
    for (const proj of this.projectiles) {
      const glow = c.createRadialGradient(proj.x, proj.y, 1, proj.x, proj.y, 24);
      glow.addColorStop(0, "rgba(190,160,255,0.9)");
      glow.addColorStop(1, "rgba(120,80,255,0)");
      c.fillStyle = glow;
      c.beginPath(); c.arc(proj.x, proj.y, 24, 0, Math.PI * 2); c.fill();
      c.fillStyle = "#e6dcff";
      c.beginPath(); c.arc(proj.x, proj.y, proj.r * 0.55, 0, Math.PI * 2); c.fill();
      // Rotating magic star (Kenney Particle Pack), additive.
      this.drawEffect(
        "magicEffect", proj.x, proj.y, 58, 0.75,
        this.time * 6 + proj.x * 0.02,
      );
    }

    if (this.playerHp > 0) this.drawPlayer();

    // Taunt bubble.
    if (this.tauntTimer > 0 && this.bossState !== "dead") {
      c.font = "italic 16px Georgia, serif";
      const w = c.measureText(`“${this.taunt}”`).width + 28;
      const x = clamp(centerX(this.boss) - w / 2, 10, VIEW_W - w - 10);
      const y = Math.max(64, this.boss.y - 86);
      c.fillStyle = "rgba(8,8,16,0.82)";
      c.beginPath(); c.roundRect(x, y, w, 34, 9); c.fill();
      c.strokeStyle = "rgba(255,255,255,0.35)";
      c.lineWidth = 1;
      c.stroke();
      c.fillStyle = "#f0f0fa";
      c.textAlign = "center";
      c.fillText(`“${this.taunt}”`, x + w / 2, y + 22);
    }

    this.drawHud(true);
    this.drawMessage();
  }

  private drawHud(inFight: boolean): void {
    const c = this.ctx;
    c.textAlign = "left";
    // Player HP.
    c.fillStyle = "rgba(0,0,0,0.45)";
    c.fillRect(18, 16, 238, 52);
    c.fillStyle = "#3a3a55";
    c.fillRect(28, 34, 218, 14);
    c.fillStyle = this.playerHp / this.stats.maxHp > 0.3 ? "#7ee787" : "#ff7b7b";
    c.fillRect(28, 34, 218 * clamp(this.playerHp / this.stats.maxHp, 0, 1), 14);
    c.fillStyle = "#ffffff";
    c.font = "bold 13px system-ui, sans-serif";
    c.fillText(`HP ${Math.ceil(this.playerHp)} / ${this.stats.maxHp}`, 28, 30);
    // Potions + dash pips.
    c.font = "13px system-ui, sans-serif";
    if (this.drawIcon("iconPotion", 37, 58, 20)) {
      c.fillText(`${"●".repeat(this.potions)}${"○".repeat(Math.max(0, 3 - this.potions))}  (Q)`, 52, 63);
    } else {
      c.fillText(`🧪 ${"●".repeat(this.potions)}${"○".repeat(Math.max(0, 3 - this.potions))}  (Q)`, 28, 63);
    }
    c.fillText(`Dash ${"◆".repeat(this.dashesLeft)}${"◇".repeat(Math.max(0, this.stats.maxDashes - this.dashesLeft))}`, 150, 63);

    c.textAlign = "right";
    c.fillStyle = "#d7d7ea";
    c.font = "bold 14px system-ui, sans-serif";
    c.fillText(`Generation ${this.generation} · Wins ${this.wins}`, VIEW_W - 20, 30);
    if (inFight && this.lockedLoadout.length > 0) {
      c.font = "12px system-ui, sans-serif";
      c.fillStyle = "#a9a9c4";
      const names = this.lockedLoadout
        .map((id) => POWER_UPS.find((p) => p.id === id)?.short ?? id)
        .join(" · ");
      c.fillText(names, VIEW_W - 20, 50);
    }

    if (inFight) {
      // Boss bar.
      const w = 560;
      const x = (VIEW_W - w) / 2;
      c.textAlign = "center";
      c.fillStyle = "#ffffff";
      c.font = "bold 17px Georgia, serif";
      c.fillText(this.phase3 ? "THE SHADOW — PHASE 3" : this.phase2 ? "THE SHADOW — ENRAGED" : "THE SHADOW", VIEW_W / 2, VIEW_H - 42);
      c.fillStyle = "rgba(0,0,0,0.55)";
      c.fillRect(x - 4, VIEW_H - 36, w + 8, 18);
      c.fillStyle = "#3a3a55";
      c.fillRect(x, VIEW_H - 32, w, 10);
      c.fillStyle = this.phase2 ? "#ff4444" : "#b8b8d8";
      c.fillRect(x, VIEW_H - 32, w * clamp(this.bossHp / this.bossMaxHp, 0, 1), 10);
      // Phase-2 threshold tick.
      const threshold = bossDerivedStats(this.genome, false).phase2Threshold;
      c.fillStyle = "#ffd479";
      c.fillRect(x + w * threshold - 1, VIEW_H - 35, 2, 16);
    }
  }

  private drawMessage(): void {
    if (this.messageTimer <= 0 || !this.message) return;
    const c = this.ctx;
    c.font = "15px system-ui, sans-serif";
    const w = c.measureText(this.message).width + 32;
    const x = (VIEW_W - w) / 2;
    c.fillStyle = "rgba(8,8,16,0.78)";
    c.beginPath(); c.roundRect(x, 108, w, 34, 9); c.fill();
    c.fillStyle = "#f0f0fa";
    c.textAlign = "center";
    c.fillText(this.message, VIEW_W / 2, 130);
  }

  private drawLearning(): void {
    const c = this.ctx;
    if (!this.learning) return;
    const { result, observations, won, prediction } = this.learning;
    c.fillStyle = "rgba(6,6,12,0.72)";
    c.fillRect(0, 0, VIEW_W, VIEW_H);
    const panelW = 680;
    const x = (VIEW_W - panelW) / 2;
    c.fillStyle = "#151524";
    c.beginPath(); c.roundRect(x, 42, panelW, 456, 14); c.fill();
    c.strokeStyle = won ? "#7ee787" : "#ff7b7b";
    c.lineWidth = 2;
    c.stroke();

    c.textAlign = "center";
    c.fillStyle = won ? "#7ee787" : "#ff9d9d";
    c.font = "bold 30px Georgia, serif";
    c.fillText(won ? "THE SHADOW FALLS" : "YOU DIED", VIEW_W / 2, 92);
    c.fillStyle = "#d7d7ea";
    c.font = "15px system-ui, sans-serif";
    c.fillText(
      `Score: ${this.wins} win${this.wins === 1 ? "" : "s"} · survived to generation ${this.generation} · ${this.attempts} attempts` +
        (this.generation > 12
          ? ` · ascension: ${[
              behavioralAscension(this.generation).feintChains > 0 ? "feint chains" : "",
              behavioralAscension(this.generation).volleyCount > 0 ? "eruption volley" : "",
              behavioralAscension(this.generation).teleportChance > 0 ? "teleport" : "",
              behavioralAscension(this.generation).phase3 ? "phase 3" : "",
            ].filter(Boolean).join(" + ")}`
          : ""),
      VIEW_W / 2, 118,
    );

    c.textAlign = "left";
    let y = 150;
    c.fillStyle = "#ffffff";
    c.font = "bold 16px system-ui, sans-serif";
    c.fillText("What it noticed about you:", x + 42, y);
    y += 24;
    c.font = "14.5px system-ui, sans-serif";
    c.fillStyle = "#c9c9e2";
    for (const obs of observations.slice(0, 4)) {
      c.fillText(`•  ${obs}`, x + 52, y);
      y += 21;
    }
    y += 10;
    c.fillStyle = "#ffffff";
    c.font = "bold 16px system-ui, sans-serif";
    c.fillText(`How generation ${this.generation} changed:`, x + 42, y);
    y += 24;
    c.font = "14.5px system-ui, sans-serif";
    if (result.changes.length === 0) {
      c.fillStyle = "#c9c9e2";
      c.fillText("•  Barely at all — you gave it little to learn from.", x + 52, y);
      y += 21;
    }
    for (const change of result.changes.slice(0, 4)) {
      const up = change.after > change.before;
      c.fillStyle = up ? "#ffb84d" : "#8fd0ff";
      c.fillText(
        `${up ? "▲" : "▼"} ${change.label} ${Math.round(change.before * 100)} → ${Math.round(change.after * 100)}`,
        x + 52, y,
      );
      c.fillStyle = "#a9a9c4";
      c.fillText(`— ${change.reason}`, x + 292, y);
      y += 21;
    }

    // Move prediction (MLP vs dumb baseline, held-out last attempt).
    y += 10;
    c.fillStyle = "#ffffff";
    c.font = "bold 16px system-ui, sans-serif";
    c.fillText("Move prediction:", x + 42, y);
    y += 24;
    c.font = "14.5px system-ui, sans-serif";
    c.fillStyle = "#c9c9e2";
    if (prediction.baselineAccuracy !== null && prediction.mlpAccuracy !== null) {
      const basePct = Math.round(prediction.baselineAccuracy * 100);
      const mlpPct = Math.round(prediction.mlpAccuracy * 100);
      c.fillText(
        `•  Last attempt: baseline ${basePct}% · MLP ${mlpPct}% ` +
          `(${prediction.evalSamples} moments, ${prediction.totalSamples} logged)`,
        x + 52,
        y,
      );
    } else if (prediction.totalSamples < PREDICTION_MIN_SAMPLES) {
      c.fillText(
        `•  Still learning your moves: ${prediction.totalSamples}/${PREDICTION_MIN_SAMPLES} ` +
          `moments logged before it predicts.`,
        x + 52,
        y,
      );
    } else {
      c.fillText(
        `•  ${prediction.totalSamples} moments logged — accuracy needs a ` +
          `previous attempt to test honestly.`,
        x + 52,
        y,
      );
    }
    y += 21;
    c.fillText(`•  ${prediction.insight}`, x + 52, y);
    y += 21;

    c.textAlign = "center";
    c.fillStyle = "#ffffff";
    c.font = "bold 16px system-ui, sans-serif";
    const pulse = 0.65 + Math.sin(this.time * 4) * 0.35;
    c.globalAlpha = pulse;
    c.fillText("Press Enter or click to return to the prep room", VIEW_W / 2, 472);
    c.globalAlpha = 1;
  }

  private drawPaused(): void {
    const c = this.ctx;
    c.fillStyle = "rgba(6,6,12,0.66)";
    c.fillRect(0, 0, VIEW_W, VIEW_H);
    c.fillStyle = "#ffffff";
    c.textAlign = "center";
    c.font = "bold 34px Georgia, serif";
    c.fillText("PAUSED", VIEW_W / 2, VIEW_H / 2 - 8);
    c.font = "15px system-ui, sans-serif";
    c.fillText("Esc / P to resume · R abandons the attempt (boss learns nothing)", VIEW_W / 2, VIEW_H / 2 + 26);
  }

  private drawParticles(): void {
    const c = this.ctx;
    for (const pt of this.particles) {
      c.globalAlpha = clamp(pt.life * 2, 0, 1);
      if (pt.text) {
        c.fillStyle = pt.color;
        c.font = "bold 15px system-ui, sans-serif";
        c.textAlign = "center";
        c.fillText(pt.text, pt.x, pt.y);
      } else {
        c.fillStyle = pt.color;
        c.fillRect(pt.x - 2, pt.y - 2, 4, 4);
      }
    }
    c.globalAlpha = 1;
  }
}
