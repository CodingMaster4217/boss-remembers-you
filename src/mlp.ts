/**
 * A tiny multi-layer perceptron built from scratch — no ML libraries.
 *
 * Architecture: input -> hidden (tanh) -> output (softmax).
 * Training: hand-written backpropagation of cross-entropy loss with
 * Adam, mini-batches, L2 weight decay, and per-class loss weights
 * (so the dominant "none" class doesn't swallow the rare actions).
 * Deterministic given a seed, which keeps tests reproducible.
 */

export interface TrainingSample {
  x: readonly number[];
  y: number; // class index
}

export interface SerializedMlp {
  version: 1;
  inputSize: number;
  hiddenSize: number;
  outputSize: number;
  w1: number[]; // hidden x input, row-major
  b1: number[];
  w2: number[]; // output x hidden, row-major
  b2: number[];
}

export interface TrainOptions {
  epochs?: number;
  batchSize?: number;
  learningRate?: number;
  weightDecay?: number;
  seed?: number;
  /** Per-class loss weights (length = outputSize). Default: all 1. */
  classWeights?: readonly number[];
}

/** Deterministic PRNG (mulberry32) for init and shuffling. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Mlp {
  readonly inputSize: number;
  readonly hiddenSize: number;
  readonly outputSize: number;
  private w1: Float64Array;
  private b1: Float64Array;
  private w2: Float64Array;
  private b2: Float64Array;

  constructor(inputSize: number, hiddenSize: number, outputSize: number, seed = 1234) {
    this.inputSize = inputSize;
    this.hiddenSize = hiddenSize;
    this.outputSize = outputSize;
    const rng = seededRng(seed);
    // Xavier/Glorot uniform init, suited to tanh.
    const init = (fanIn: number, fanOut: number, n: number): Float64Array => {
      const limit = Math.sqrt(6 / (fanIn + fanOut));
      const arr = new Float64Array(n);
      for (let i = 0; i < n; i++) arr[i] = (rng() * 2 - 1) * limit;
      return arr;
    };
    this.w1 = init(inputSize, hiddenSize, hiddenSize * inputSize);
    this.b1 = new Float64Array(hiddenSize);
    this.w2 = init(hiddenSize, outputSize, outputSize * hiddenSize);
    this.b2 = new Float64Array(outputSize);
  }

  static deserialize(data: SerializedMlp): Mlp | null {
    if (
      !data ||
      data.version !== 1 ||
      data.w1.length !== data.hiddenSize * data.inputSize ||
      data.b1.length !== data.hiddenSize ||
      data.w2.length !== data.outputSize * data.hiddenSize ||
      data.b2.length !== data.outputSize ||
      ![...data.w1, ...data.b1, ...data.w2, ...data.b2].every(Number.isFinite)
    ) {
      return null;
    }
    const mlp = new Mlp(data.inputSize, data.hiddenSize, data.outputSize, 1);
    mlp.w1 = Float64Array.from(data.w1);
    mlp.b1 = Float64Array.from(data.b1);
    mlp.w2 = Float64Array.from(data.w2);
    mlp.b2 = Float64Array.from(data.b2);
    return mlp;
  }

  serialize(): SerializedMlp {
    const round = (arr: Float64Array): number[] =>
      Array.from(arr, (v) => Math.round(v * 1e6) / 1e6);
    return {
      version: 1,
      inputSize: this.inputSize,
      hiddenSize: this.hiddenSize,
      outputSize: this.outputSize,
      w1: round(this.w1),
      b1: round(this.b1),
      w2: round(this.w2),
      b2: round(this.b2),
    };
  }

  private forward(x: readonly number[]): { hidden: Float64Array; probs: Float64Array } {
    const { inputSize, hiddenSize, outputSize } = this;
    const hidden = new Float64Array(hiddenSize);
    for (let h = 0; h < hiddenSize; h++) {
      let sum = this.b1[h] ?? 0;
      const base = h * inputSize;
      for (let i = 0; i < inputSize; i++) sum += (this.w1[base + i] ?? 0) * (x[i] ?? 0);
      hidden[h] = Math.tanh(sum);
    }
    const logits = new Float64Array(outputSize);
    let max = -Infinity;
    for (let o = 0; o < outputSize; o++) {
      let sum = this.b2[o] ?? 0;
      const base = o * hiddenSize;
      for (let h = 0; h < hiddenSize; h++) sum += (this.w2[base + h] ?? 0) * (hidden[h] ?? 0);
      logits[o] = sum;
      if (sum > max) max = sum;
    }
    const probs = new Float64Array(outputSize);
    let total = 0;
    for (let o = 0; o < outputSize; o++) {
      probs[o] = Math.exp((logits[o] ?? 0) - max);
      total += probs[o] ?? 0;
    }
    for (let o = 0; o < outputSize; o++) probs[o] = (probs[o] ?? 0) / total;
    return { hidden, probs };
  }

  /** Softmax class probabilities for one input vector. */
  predictProbs(x: readonly number[]): number[] {
    return Array.from(this.forward(x).probs);
  }

  predict(x: readonly number[]): number {
    const probs = this.forward(x).probs;
    let best = 0;
    for (let o = 1; o < probs.length; o++) {
      if ((probs[o] ?? 0) > (probs[best] ?? 0)) best = o;
    }
    return best;
  }

  /** Mean (unweighted) cross-entropy loss over samples. */
  loss(samples: readonly TrainingSample[]): number {
    if (samples.length === 0) return 0;
    let total = 0;
    for (const s of samples) {
      const probs = this.forward(s.x).probs;
      total += -Math.log(Math.max(1e-12, probs[s.y] ?? 0));
    }
    return total / samples.length;
  }

  accuracy(samples: readonly TrainingSample[]): number {
    if (samples.length === 0) return 0;
    let correct = 0;
    for (const s of samples) if (this.predict(s.x) === s.y) correct += 1;
    return correct / samples.length;
  }

  /**
   * Train with Adam on mini-batches. Returns mean loss before/after
   * (measured on the training set) for honest reporting/tests.
   */
  train(
    samples: readonly TrainingSample[],
    options: TrainOptions = {},
  ): { initialLoss: number; finalLoss: number } {
    const epochs = options.epochs ?? 20;
    const batchSize = Math.max(1, options.batchSize ?? 32);
    const lr = options.learningRate ?? 0.01;
    const weightDecay = options.weightDecay ?? 1e-4;
    const classWeights = options.classWeights;
    const rng = seededRng(options.seed ?? 987654321);
    const initialLoss = this.loss(samples);
    if (samples.length === 0 || epochs <= 0) {
      return { initialLoss, finalLoss: initialLoss };
    }

    const { inputSize, hiddenSize, outputSize } = this;
    // Adam moment estimates, one per parameter array.
    const params = [this.w1, this.b1, this.w2, this.b2];
    const m = params.map((p) => new Float64Array(p.length));
    const v = params.map((p) => new Float64Array(p.length));
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;
    let step = 0;

    const order = samples.map((_, i) => i);
    const gw1 = new Float64Array(this.w1.length);
    const gb1 = new Float64Array(hiddenSize);
    const gw2 = new Float64Array(this.w2.length);
    const gb2 = new Float64Array(outputSize);
    const grads = [gw1, gb1, gw2, gb2];

    for (let epoch = 0; epoch < epochs; epoch++) {
      // Fisher-Yates shuffle with the seeded rng.
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = order[i] ?? 0;
        order[i] = order[j] ?? 0;
        order[j] = tmp;
      }
      for (let start = 0; start < order.length; start += batchSize) {
        const batch = order.slice(start, start + batchSize);
        for (const g of grads) g.fill(0);

        for (const idx of batch) {
          const sample = samples[idx];
          if (!sample) continue;
          const { hidden, probs } = this.forward(sample.x);
          const weight = classWeights?.[sample.y] ?? 1;
          const scale = weight / batch.length;

          // dL/dlogits = weight * (softmax - one-hot), averaged over batch.
          const dLogits = new Float64Array(outputSize);
          for (let o = 0; o < outputSize; o++) {
            dLogits[o] = ((probs[o] ?? 0) - (o === sample.y ? 1 : 0)) * scale;
          }
          // Output layer gradients + backprop into hidden activations.
          const dHidden = new Float64Array(hiddenSize);
          for (let o = 0; o < outputSize; o++) {
            const base = o * hiddenSize;
            gb2[o] = (gb2[o] ?? 0) + (dLogits[o] ?? 0);
            for (let h = 0; h < hiddenSize; h++) {
              gw2[base + h] = (gw2[base + h] ?? 0) + (dLogits[o] ?? 0) * (hidden[h] ?? 0);
              dHidden[h] =
                (dHidden[h] ?? 0) + (dLogits[o] ?? 0) * (this.w2[base + h] ?? 0);
            }
          }
          // Through tanh: d/dz = (1 - tanh(z)^2).
          for (let h = 0; h < hiddenSize; h++) {
            const act = hidden[h] ?? 0;
            const dz = (dHidden[h] ?? 0) * (1 - act * act);
            gb1[h] = (gb1[h] ?? 0) + dz;
            const base = h * inputSize;
            for (let i = 0; i < inputSize; i++) {
              gw1[base + i] = (gw1[base + i] ?? 0) + dz * (sample.x[i] ?? 0);
            }
          }
        }

        // Adam update (L2 decay on weight matrices only, not biases).
        step += 1;
        const biasCorr1 = 1 - Math.pow(beta1, step);
        const biasCorr2 = 1 - Math.pow(beta2, step);
        for (let p = 0; p < params.length; p++) {
          const param = params[p];
          const grad = grads[p];
          const mp = m[p];
          const vp = v[p];
          if (!param || !grad || !mp || !vp) continue;
          const decay = p === 0 || p === 2 ? weightDecay : 0;
          for (let i = 0; i < param.length; i++) {
            const g = (grad[i] ?? 0) + decay * (param[i] ?? 0);
            mp[i] = beta1 * (mp[i] ?? 0) + (1 - beta1) * g;
            vp[i] = beta2 * (vp[i] ?? 0) + (1 - beta2) * g * g;
            const mHat = (mp[i] ?? 0) / biasCorr1;
            const vHat = (vp[i] ?? 0) / biasCorr2;
            param[i] = (param[i] ?? 0) - (lr * mHat) / (Math.sqrt(vHat) + eps);
          }
        }
      }
    }
    return { initialLoss, finalLoss: this.loss(samples) };
  }
}

/**
 * Inverse-square-root class weights, capped, so rare actions (potion,
 * dash) count more than the dominant "none" without exploding.
 * Weights are normalised to mean 1 over classes present.
 */
export function classWeightsFor(
  samples: readonly TrainingSample[],
  outputSize: number,
  cap = 4,
): number[] {
  const counts = new Array<number>(outputSize).fill(0);
  for (const s of samples) counts[s.y] = (counts[s.y] ?? 0) + 1;
  const raw = counts.map((c) => (c > 0 ? Math.min(cap, 1 / Math.sqrt(c)) : 0));
  const present = raw.filter((w) => w > 0);
  const mean = present.length > 0 ? present.reduce((a, b) => a + b, 0) / present.length : 1;
  return raw.map((w) => (w > 0 ? w / mean : 1));
}
