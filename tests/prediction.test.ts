import { describe, expect, it } from "vitest";
import { Mlp, classWeightsFor, seededRng } from "../src/mlp";
import {
  ACTION_INDEX,
  ActionLogger,
  BaselinePredictor,
  FEATURE_COUNT,
  appendSamples,
  extractFeatures,
  parsePredictionStore,
  predictionInsight,
  serializePredictionStore,
  trainAndEvaluate,
  type ActionSample,
  type RawFightState,
} from "../src/predictor";
import { applyPredictionBias, attackWeights } from "../src/bossAI";
import { startingGenome } from "../src/genes";
import { parseSaveData } from "../src/game";

function rawState(overrides: Partial<RawFightState> = {}): RawFightState {
  return {
    playerX: 300,
    bossX: 700,
    arenaWidth: 960,
    playerGrounded: true,
    heightAboveFloor: 0,
    playerVx: 0,
    playerVy: 0,
    playerFacing: 1,
    bossState: "idle",
    bossMove: "slashCombo",
    bossVx: 0,
    phase2: false,
    playerHpFrac: 1,
    bossHpFrac: 1,
    potionsLeft: 3,
    dashesLeft: 1,
    playerHealing: false,
    loadout: ["doubleJump", "extraDash", "range"],
    ...overrides,
  };
}

describe("feature extraction", () => {
  it("produces FEATURE_COUNT normalised features, even at extremes", () => {
    const f = extractFeatures(
      rawState({
        playerX: 0,
        bossX: 960,
        heightAboveFloor: 9999,
        playerVx: -9999,
        playerVy: 9999,
        playerHpFrac: 2,
        bossHpFrac: -1,
        potionsLeft: 99,
        dashesLeft: 99,
      }),
    );
    expect(f).toHaveLength(FEATURE_COUNT);
    for (const v of f) {
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("encodes boss state, loadout and facing direction", () => {
    const f = extractFeatures(
      rawState({ bossState: "telegraph", bossMove: "groundEruption", playerFacing: -1 }),
    );
    expect(f[8]).toBe(1); // telegraphing one-hot
    expect(f[7]).toBe(0);
    expect(f[19]).toBe(1); // ground move
    expect(f[16]).toBe(1); // double jump loadout
    expect(f[6]).toBe(-1); // facing away from boss (boss is to the right)
    expect(f[0]).toBeLessThan(0); // player left of boss
  });
});

describe("ActionLogger labelling", () => {
  it("labels snapshots with the next action inside the window only", () => {
    const log = new ActionLogger(1);
    const feats = extractFeatures(rawState());
    log.snapshot(feats, 1.0);
    log.snapshot(feats, 1.2);
    // Dash at t=1.3 labels both snapshots (within 0.35s, taken before it).
    log.recordAction("dashLeft", 1.3);
    expect(log.samples).toHaveLength(2);
    expect(log.samples.every((s) => s.y === ACTION_INDEX.dashLeft)).toBe(true);

    // A snapshot taken at/after an action is not labelled by that action.
    log.snapshot(feats, 1.3);
    log.recordAction("slash", 1.3);
    expect(log.samples).toHaveLength(2);
    // ...it expires as "none" instead.
    log.tick(1.7);
    expect(log.samples).toHaveLength(3);
    expect(log.samples[2]?.y).toBe(ACTION_INDEX.none);
  });

  it("expires old snapshots as none and discards pending on demand", () => {
    const log = new ActionLogger(2);
    const feats = extractFeatures(rawState());
    log.snapshot(feats, 0);
    log.tick(0.36);
    expect(log.samples[0]?.y).toBe(ACTION_INDEX.none);
    log.snapshot(feats, 1);
    log.discardPending();
    log.tick(2);
    expect(log.samples).toHaveLength(1);
  });
});

describe("dataset cap + persistence", () => {
  it("keeps only the most recent samples", () => {
    const mk = (a: number): ActionSample => ({
      f: new Array(FEATURE_COUNT).fill(0),
      y: ACTION_INDEX.none,
      a,
    });
    const merged = appendSamples([mk(1), mk(2)], [mk(3), mk(4)], 3);
    expect(merged.map((s) => s.a)).toEqual([2, 3, 4]);
  });

  it("round-trips the prediction store and rejects corrupt data", () => {
    const store = {
      version: 1 as const,
      samples: [{ f: extractFeatures(rawState()), y: ACTION_INDEX.jump, a: 3 }],
      weights: null,
      lastSummary: null,
    };
    const parsed = parsePredictionStore(serializePredictionStore(store));
    expect(parsed.samples).toHaveLength(1);
    expect(parsed.samples[0]?.y).toBe(ACTION_INDEX.jump);
    expect(parsePredictionStore("not json").samples).toEqual([]);
    expect(parsePredictionStore(null).samples).toEqual([]);
    expect(
      parsePredictionStore(JSON.stringify({ version: 99, samples: store.samples })).samples,
    ).toEqual([]);
  });
});

describe("save migration", () => {
  it("migrates the pre-MLP save format without wiping the boss", () => {
    const oldSave = JSON.stringify({
      genome: { ...startingGenome(), aggression: 0.9 },
      generation: 8,
      wins: 2,
      attempts: 11,
      lastHabits: null,
    });
    const migrated = parseSaveData(oldSave);
    expect(migrated?.version).toBe(2);
    expect(migrated?.generation).toBe(8);
    expect(migrated?.wins).toBe(2);
    expect(migrated?.attempts).toBe(11);
    expect(migrated?.genome.aggression).toBe(0.9);
    expect(parseSaveData(null)).toBeNull();
    expect(parseSaveData("{broken")).toBeNull();
  });
});

describe("BaselinePredictor", () => {
  it("learns conditional frequencies per context bucket", () => {
    const telegraphClose = extractFeatures(
      rawState({ playerX: 600, bossState: "telegraph" }),
    );
    const calmFar = extractFeatures(rawState({ playerX: 100, bossState: "idle" }));
    const samples: ActionSample[] = [
      ...Array.from({ length: 30 }, () => ({ f: telegraphClose, y: ACTION_INDEX.dashLeft, a: 1 })),
      ...Array.from({ length: 10 }, () => ({ f: telegraphClose, y: ACTION_INDEX.none, a: 1 })),
      ...Array.from({ length: 30 }, () => ({ f: calmFar, y: ACTION_INDEX.slash, a: 1 })),
      ...Array.from({ length: 10 }, () => ({ f: calmFar, y: ACTION_INDEX.none, a: 1 })),
    ];
    const baseline = new BaselinePredictor();
    baseline.train(samples);
    expect(baseline.predict(telegraphClose)).toBe(ACTION_INDEX.dashLeft);
    expect(baseline.predict(calmFar)).toBe(ACTION_INDEX.slash);
    const probs = baseline.predictProbs(telegraphClose);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(baseline.accuracy(samples)).toBeGreaterThan(0.7);
  });
});

/**
 * Synthetic learnable pattern the baseline bucket cannot see:
 * dash direction depends on the SIGN of dx (which side the boss is on),
 * jumping when airborne, slash when close+grounded, else mostly none.
 */
function syntheticSamples(n: number, seed: number, attempt: number): ActionSample[] {
  const rng = seededRng(seed);
  const samples: ActionSample[] = [];
  for (let i = 0; i < n; i++) {
    const playerX = 60 + rng() * 840;
    const bossX = 60 + rng() * 840;
    const grounded = rng() < 0.65;
    const telegraph = rng() < 0.4;
    const f = extractFeatures(
      rawState({
        playerX,
        bossX,
        playerGrounded: grounded,
        heightAboveFloor: grounded ? 0 : 40 + rng() * 160,
        playerFacing: rng() < 0.5 ? 1 : -1,
        bossState: telegraph ? "telegraph" : "idle",
        playerHpFrac: 0.3 + rng() * 0.7,
      }),
    );
    const dist = Math.abs(playerX - bossX);
    let y = ACTION_INDEX.none;
    const roll = rng();
    if (telegraph && grounded && roll < 0.85) {
      y = playerX < bossX ? ACTION_INDEX.dashLeft : ACTION_INDEX.dashRight;
    } else if (!grounded && roll < 0.55) {
      y = ACTION_INDEX.jump;
    } else if (grounded && dist < 170 && roll < 0.6) {
      y = ACTION_INDEX.slash;
    }
    samples.push({ f, y, a: attempt });
  }
  return samples;
}

describe("MLP from scratch", () => {
  it("softmax outputs sum to 1 and training reduces loss", () => {
    const samples = syntheticSamples(300, 7, 1);
    const mlp = new Mlp(FEATURE_COUNT, 24, 6, 42);
    const probs = mlp.predictProbs(samples[0]?.f ?? []);
    expect(probs).toHaveLength(6);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    const training = samples.map((s) => ({ x: s.f, y: s.y }));
    const { initialLoss, finalLoss } = mlp.train(training, {
      epochs: 15,
      seed: 5,
      classWeights: classWeightsFor(training, 6),
    });
    expect(finalLoss).toBeLessThan(initialLoss);
  });

  it("learns the synthetic pattern well above chance and above baseline", () => {
    const train = syntheticSamples(900, 11, 1);
    const heldOut = syntheticSamples(400, 99, 2);
    const { summary, model } = trainAndEvaluate(train, heldOut);
    expect(model).not.toBeNull();
    expect(summary.baselineAccuracy).not.toBeNull();
    expect(summary.mlpAccuracy).not.toBeNull();
    // Chance is ~1/6; the majority class ("none") is well under this.
    expect(summary.mlpAccuracy ?? 0).toBeGreaterThan(0.55);
    expect(summary.mlpAccuracy ?? 0).toBeGreaterThan(summary.baselineAccuracy ?? 1);
    expect(summary.usingPredictions).toBe(true);
  });

  it("reports still-learning instead of fake numbers with too little data", () => {
    const { summary, model } = trainAndEvaluate([], syntheticSamples(40, 3, 1));
    expect(summary.baselineAccuracy).toBeNull();
    expect(summary.mlpAccuracy).toBeNull();
    expect(summary.usingPredictions).toBe(false);
    expect(model).toBeNull();
  });

  it("serialises and restores weights faithfully", () => {
    const samples = syntheticSamples(200, 21, 1);
    const mlp = new Mlp(FEATURE_COUNT, 24, 6, 42);
    mlp.train(samples.map((s) => ({ x: s.f, y: s.y })), { epochs: 5, seed: 5 });
    const restored = Mlp.deserialize(mlp.serialize());
    expect(restored).not.toBeNull();
    const probe = samples[0]?.f ?? [];
    const before = mlp.predictProbs(probe);
    const after = restored?.predictProbs(probe) ?? [];
    for (let i = 0; i < 6; i++) expect(after[i]).toBeCloseTo(before[i] ?? 0, 4);
    expect(Mlp.deserialize({ ...mlp.serialize(), w1: [1, 2] })).toBeNull();
  });
});

describe("prediction bias fairness caps", () => {
  it("multipliers stay within [0.7, 1.8] and zero weights stay zero", () => {
    const ctx = {
      distance: 200,
      playerAirborne: false,
      playerHealing: false,
      phase2: false,
      loadout: ["doubleJump", "damage", "health"] as const,
      playerDashHeavy: false,
      playerGroundHeavy: false,
    };
    const base = attackWeights(startingGenome(), ctx);
    // Extreme prediction: certain dash.
    const biased = applyPredictionBias({ ...base }, [0.5, 0.5, 0, 0, 0, 0]);
    expect(biased.feint).toBeGreaterThan(base.feint);
    for (const move of Object.keys(base) as (keyof typeof base)[]) {
      if (base[move] > 0) {
        expect(biased[move] / base[move]).toBeLessThanOrEqual(1.8 + 1e-9);
        expect(biased[move] / base[move]).toBeGreaterThanOrEqual(0.7 - 1e-9);
      } else {
        expect(biased[move]).toBe(0);
      }
    }
    // No prediction supplied -> weights identical to before the MLP existed.
    expect(attackWeights(startingGenome(), ctx)).toEqual(base);
  });
});

describe("predictionInsight", () => {
  it("names the most predictable habit in plain language", () => {
    const f = extractFeatures(rawState({ playerX: 600, bossState: "telegraph" }));
    const samples: ActionSample[] = [
      ...Array.from({ length: 40 }, () => ({ f, y: ACTION_INDEX.dashLeft, a: 1 })),
      ...Array.from({ length: 10 }, () => ({ f, y: ACTION_INDEX.none, a: 1 })),
    ];
    const insight = predictionInsight(samples);
    expect(insight).toContain("dash left");
    expect(insight.length).toBeLessThan(90);
    expect(predictionInsight([])).toContain("still gathering");
  });
});
