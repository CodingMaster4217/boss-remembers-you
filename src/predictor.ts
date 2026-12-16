import { Mlp, classWeightsFor, type SerializedMlp, type TrainingSample } from "./mlp";
import type { BossMoveId } from "./habits";
import type { PowerUpId } from "./loadout";

/**
 * Move prediction: action logging, a dumb conditional-frequency
 * baseline, and an MLP (see mlp.ts) that learns to predict the
 * player's NEXT action from a snapshot of the fight.
 *
 * Classes (index order matters — bossAI bias mapping uses it):
 *   0 dashLeft, 1 dashRight, 2 jump, 3 slash, 4 potion, 5 none
 */
export const ACTION_CLASSES = [
  "dashLeft",
  "dashRight",
  "jump",
  "slash",
  "potion",
  "none",
] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];
export const ACTION_INDEX: Record<ActionClass, number> = {
  dashLeft: 0,
  dashRight: 1,
  jump: 2,
  slash: 3,
  potion: 4,
  none: 5,
};
export const ACTION_LABELS: Record<ActionClass, string> = {
  dashLeft: "dash left",
  dashRight: "dash right",
  jump: "jump",
  slash: "slash",
  potion: "drink a potion",
  none: "hold still",
};

export const SAMPLE_INTERVAL_SEC = 0.2;
export const LABEL_WINDOW_SEC = 0.35;
export const DATASET_CAP = 4000;
/** Boss only starts using predictions once this many samples exist. */
export const PREDICTION_MIN_SAMPLES = 150;
const TRAIN_SAMPLE_CAP = 1400;
const TRAIN_EPOCHS = 14;
const HIDDEN_SIZE = 24;

export type BossStateName = "intro" | "idle" | "telegraph" | "attack" | "recover" | "dead";

/** Raw fight state the game hands over for one snapshot. */
export interface RawFightState {
  playerX: number;
  bossX: number;
  arenaWidth: number;
  playerGrounded: boolean;
  /** Pixels the player's feet are above the floor. */
  heightAboveFloor: number;
  playerVx: number;
  playerVy: number;
  playerFacing: 1 | -1;
  bossState: BossStateName;
  bossMove: BossMoveId;
  bossVx: number;
  phase2: boolean;
  playerHpFrac: number;
  bossHpFrac: number;
  potionsLeft: number;
  dashesLeft: number;
  playerHealing: boolean;
  loadout: readonly PowerUpId[];
}

/**
 * Feature list (23 features, all roughly in [-1, 1] or [0, 1]):
 *  0 signed dx player-boss / arena width      12 player HP fraction
 *  1 distance / arena width                   13 boss HP fraction
 *  2 grounded (0/1)                           14 potions left / 3
 *  3 height above floor / 300 (clamped)       15 dashes left / 2
 *  4 player vx / 745 (dash speed)             16 loadout: double jump
 *  5 player vy / 900 (clamped)                17 loadout: extra dash
 *  6 facing toward boss (+1/-1)               18 loadout: long blade
 *  7 boss idle/intro (one-hot)                19 boss move is ground (sweep/eruption)
 *  8 boss telegraphing (one-hot)              20 boss move is ranged (bolt/barrage)
 *  9 boss attacking (one-hot)                 21 player arena position [-1,1]
 * 10 boss recovering (one-hot)                22 player currently drinking potion
 * 11 phase 2 (0/1)
 */
export const FEATURE_COUNT = 23;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function extractFeatures(s: RawFightState): number[] {
  const dx = s.playerX - s.bossX;
  const towardBoss = Math.sign(s.bossX - s.playerX) === s.playerFacing ? 1 : -1;
  const groundMove = s.bossMove === "sweep" || s.bossMove === "groundEruption" ? 1 : 0;
  const rangedMove = s.bossMove === "projectile" || s.bossMove === "barrage" ? 1 : 0;
  return [
    clamp(dx / s.arenaWidth, -1, 1),
    clamp(Math.abs(dx) / s.arenaWidth, 0, 1),
    s.playerGrounded ? 1 : 0,
    clamp(s.heightAboveFloor / 300, 0, 1),
    clamp(s.playerVx / 745, -1, 1),
    clamp(s.playerVy / 900, -1, 1),
    towardBoss,
    s.bossState === "idle" || s.bossState === "intro" ? 1 : 0,
    s.bossState === "telegraph" ? 1 : 0,
    s.bossState === "attack" ? 1 : 0,
    s.bossState === "recover" || s.bossState === "dead" ? 1 : 0,
    s.phase2 ? 1 : 0,
    clamp(s.playerHpFrac, 0, 1),
    clamp(s.bossHpFrac, 0, 1),
    clamp(s.potionsLeft / 3, 0, 1),
    clamp(s.dashesLeft / 2, 0, 1),
    s.loadout.includes("doubleJump") ? 1 : 0,
    s.loadout.includes("extraDash") ? 1 : 0,
    s.loadout.includes("range") ? 1 : 0,
    groundMove,
    rangedMove,
    clamp((s.playerX / s.arenaWidth) * 2 - 1, -1, 1),
    s.playerHealing ? 1 : 0,
  ];
}

/** One labelled moment: features + next-action class index. */
export interface ActionSample {
  f: number[];
  y: number;
  /** Attempt number the sample came from (for hold-out evaluation). */
  a: number;
}

interface PendingSample {
  f: number[];
  t: number;
  a: number;
}

/**
 * Collects snapshots during one attempt and labels each with the
 * player's next distinct action within LABEL_WINDOW_SEC. An action
 * only labels snapshots taken strictly before it started, so a
 * snapshot can never be labelled by an action already in progress.
 */
export class ActionLogger {
  private pending: PendingSample[] = [];
  readonly samples: ActionSample[] = [];

  constructor(private attempt: number) {}

  snapshot(features: number[], t: number): void {
    this.pending.push({ f: features, t, a: this.attempt });
  }

  recordAction(action: ActionClass, t: number): void {
    const y = ACTION_INDEX[action];
    const stillPending: PendingSample[] = [];
    for (const p of this.pending) {
      if (p.t < t && t - p.t <= LABEL_WINDOW_SEC) {
        this.samples.push({ f: p.f, y, a: p.a });
      } else if (t - p.t > LABEL_WINDOW_SEC) {
        this.samples.push({ f: p.f, y: ACTION_INDEX.none, a: p.a });
      } else {
        stillPending.push(p); // snapshot at/after the action: not labelled by it
      }
    }
    this.pending = stillPending;
  }

  /** Resolve snapshots whose label window has expired as "none". */
  tick(t: number): void {
    const stillPending: PendingSample[] = [];
    for (const p of this.pending) {
      if (t - p.t > LABEL_WINDOW_SEC) {
        this.samples.push({ f: p.f, y: ACTION_INDEX.none, a: p.a });
      } else {
        stillPending.push(p);
      }
    }
    this.pending = stillPending;
  }

  /** Drop unresolved snapshots (attempt ended/abandoned mid-window). */
  discardPending(): void {
    this.pending = [];
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}

/** Append samples, keeping only the most recent `cap`. */
export function appendSamples(
  existing: readonly ActionSample[],
  added: readonly ActionSample[],
  cap = DATASET_CAP,
): ActionSample[] {
  const merged = [...existing, ...added];
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

/**
 * Dumb baseline: conditional frequency table keyed by a coarse
 * context bucket (boss state x grounded x distance bucket), with
 * Laplace smoothing and fallback to overall class frequencies.
 * This is the bar the MLP has to beat — honestly, on held-out data.
 */
export class BaselinePredictor {
  private overall = new Array<number>(ACTION_CLASSES.length).fill(0);
  private buckets = new Map<string, number[]>();
  private total = 0;

  static bucketKey(f: readonly number[]): string {
    const state = (f[8] ?? 0) > 0.5 ? "telegraph" : (f[9] ?? 0) > 0.5 ? "attack" : "calm";
    const grounded = (f[2] ?? 0) > 0.5 ? "ground" : "air";
    const dist = f[1] ?? 0;
    const distBucket = dist < 150 / 960 ? "close" : dist < 340 / 960 ? "mid" : "far";
    return `${state}|${grounded}|${distBucket}`;
  }

  train(samples: readonly ActionSample[]): void {
    this.overall = new Array<number>(ACTION_CLASSES.length).fill(0);
    this.buckets = new Map();
    this.total = samples.length;
    for (const s of samples) {
      this.overall[s.y] = (this.overall[s.y] ?? 0) + 1;
      const key = BaselinePredictor.bucketKey(s.f);
      let counts = this.buckets.get(key);
      if (!counts) {
        counts = new Array<number>(ACTION_CLASSES.length).fill(0);
        this.buckets.set(key, counts);
      }
      counts[s.y] = (counts[s.y] ?? 0) + 1;
    }
  }

  predictProbs(f: readonly number[]): number[] {
    const bucket = this.buckets.get(BaselinePredictor.bucketKey(f));
    const bucketTotal = bucket ? bucket.reduce((a, b) => a + b, 0) : 0;
    // Trust the bucket once it has a little evidence; else fall back.
    const counts = bucket && bucketTotal >= 8 ? bucket : this.overall;
    const n = counts.reduce((a, b) => a + b, 0);
    const alpha = 1; // Laplace smoothing
    return counts.map((c) => (c + alpha) / (n + alpha * ACTION_CLASSES.length));
  }

  predict(f: readonly number[]): number {
    const probs = this.predictProbs(f);
    let best = 0;
    for (let i = 1; i < probs.length; i++) {
      if ((probs[i] ?? 0) > (probs[best] ?? 0)) best = i;
    }
    return best;
  }

  accuracy(samples: readonly ActionSample[]): number {
    if (samples.length === 0) return 0;
    let correct = 0;
    for (const s of samples) if (this.predict(s.f) === s.y) correct += 1;
    return correct / samples.length;
  }

  get sampleCount(): number {
    return this.total;
  }
}

function toTraining(samples: readonly ActionSample[]): TrainingSample[] {
  return samples.map((s) => ({ x: s.f, y: s.y }));
}

function trainMlp(samples: readonly ActionSample[], seed: number): Mlp {
  const capped = samples.slice(-TRAIN_SAMPLE_CAP);
  const mlp = new Mlp(FEATURE_COUNT, HIDDEN_SIZE, ACTION_CLASSES.length, seed);
  const training = toTraining(capped);
  mlp.train(training, {
    epochs: TRAIN_EPOCHS,
    batchSize: 32,
    learningRate: 0.01,
    seed: seed + 1,
    classWeights: classWeightsFor(training, ACTION_CLASSES.length),
  });
  return mlp;
}

export interface PredictionSummary {
  totalSamples: number;
  attemptSamples: number;
  /** Held-out (most recent attempt) accuracies, null while still learning. */
  baselineAccuracy: number | null;
  mlpAccuracy: number | null;
  evalSamples: number;
  /** True once the boss is allowed to use predictions in decisions. */
  usingPredictions: boolean;
  /** Plain-language line about the most predictable habit found. */
  insight: string;
}

/**
 * Plain-language insight from the data: the recognisable situation
 * where a non-"none" action is most predictable.
 */
export function predictionInsight(samples: readonly ActionSample[]): string {
  if (samples.length < 30) {
    return "It is still gathering moments to learn from.";
  }
  const contexts: { name: string; match: (f: readonly number[]) => boolean }[] = [
    {
      name: "When it telegraphs up close",
      match: (f) => (f[8] ?? 0) > 0.5 && (f[1] ?? 1) < 200 / 960,
    },
    {
      name: "When it telegraphs from afar",
      match: (f) => (f[8] ?? 0) > 0.5 && (f[1] ?? 0) >= 200 / 960,
    },
    { name: "While you are airborne", match: (f) => (f[2] ?? 1) < 0.5 },
    {
      name: "When you are close and grounded",
      match: (f) => (f[2] ?? 0) > 0.5 && (f[1] ?? 1) < 170 / 960,
    },
    { name: "When your HP is low", match: (f) => (f[12] ?? 1) < 0.35 },
  ];
  let best: { name: string; action: ActionClass; share: number } | null = null;
  for (const ctx of contexts) {
    const inContext = samples.filter((s) => ctx.match(s.f));
    if (inContext.length < 15) continue;
    const counts = new Array<number>(ACTION_CLASSES.length).fill(0);
    for (const s of inContext) counts[s.y] = (counts[s.y] ?? 0) + 1;
    for (let y = 0; y < ACTION_CLASSES.length - 1; y++) {
      // Skip "none": holding still is not an interesting prediction.
      const share = (counts[y] ?? 0) / inContext.length;
      if (!best || share > best.share) {
        best = { name: ctx.name, action: ACTION_CLASSES[y] as ActionClass, share };
      }
    }
  }
  if (!best || best.share < 0.15) {
    return "Your next move is still hard to call — keep it that way.";
  }
  const pct = Math.round(best.share * 100);
  return `${best.name}, it expects you to ${ACTION_LABELS[best.action]} (${pct}%).`;
}

export interface TrainResult {
  summary: PredictionSummary;
  /** Model trained on all data (for boss use), null if too little data. */
  model: Mlp | null;
  baseline: BaselinePredictor;
}

/**
 * Between-attempts training + honest evaluation:
 * train baseline and MLP on earlier attempts only, score both on the
 * most recent attempt (held out), then retrain the MLP on everything
 * for the boss to use. Too little data -> "still learning", no numbers.
 */
export function trainAndEvaluate(
  priorSamples: readonly ActionSample[],
  attemptSamples: readonly ActionSample[],
): TrainResult {
  const all = appendSamples(priorSamples, attemptSamples);
  const baseline = new BaselinePredictor();
  baseline.train(all);

  let baselineAccuracy: number | null = null;
  let mlpAccuracy: number | null = null;
  if (priorSamples.length >= 80 && attemptSamples.length >= 20) {
    const evalBaseline = new BaselinePredictor();
    evalBaseline.train(priorSamples);
    baselineAccuracy = evalBaseline.accuracy(attemptSamples);
    const evalMlp = trainMlp(priorSamples, 424242);
    mlpAccuracy = evalMlp.accuracy(toTraining(attemptSamples));
  }

  const model = all.length >= 80 ? trainMlp(all, 13579) : null;
  return {
    model,
    baseline,
    summary: {
      totalSamples: all.length,
      attemptSamples: attemptSamples.length,
      baselineAccuracy,
      mlpAccuracy,
      evalSamples:
        baselineAccuracy === null ? 0 : attemptSamples.length,
      usingPredictions: model !== null && all.length >= PREDICTION_MIN_SAMPLES,
      insight: predictionInsight(all),
    },
  };
}

// ---- persistence (own localStorage key, versioned) -------------------------

export const PREDICTION_STORAGE_KEY = "boss-remembers-you-prediction-v1";

export interface PredictionStore {
  version: 1;
  samples: ActionSample[];
  weights: SerializedMlp | null;
  lastSummary: PredictionSummary | null;
}

export function serializePredictionStore(store: PredictionStore): string {
  const rounded: PredictionStore = {
    ...store,
    samples: store.samples.map((s) => ({
      f: s.f.map((v) => Math.round(v * 1000) / 1000),
      y: s.y,
      a: s.a,
    })),
  };
  return JSON.stringify(rounded);
}

export function parsePredictionStore(raw: string | null): PredictionStore {
  const empty: PredictionStore = {
    version: 1,
    samples: [],
    weights: null,
    lastSummary: null,
  };
  if (!raw) return empty;
  try {
    const data = JSON.parse(raw) as Partial<PredictionStore>;
    if (data.version !== 1 || !Array.isArray(data.samples)) return empty;
    const samples = data.samples.filter(
      (s): s is ActionSample =>
        !!s &&
        Array.isArray(s.f) &&
        s.f.length === FEATURE_COUNT &&
        s.f.every((v) => Number.isFinite(v)) &&
        Number.isInteger(s.y) &&
        s.y >= 0 &&
        s.y < ACTION_CLASSES.length,
    );
    return {
      version: 1,
      samples: samples.slice(-DATASET_CAP),
      weights: data.weights ?? null,
      lastSummary: data.lastSummary ?? null,
    };
  } catch {
    return empty;
  }
}
