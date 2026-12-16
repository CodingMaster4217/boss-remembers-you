import { beforeAll, describe, expect, it } from "vitest";
import { Game } from "../src/game";

/**
 * Entry-path test: boots the real Game against stubbed canvas/DOM and
 * plays prep room -> choose 3 -> door -> fight -> death -> learning ->
 * prep -> win -> learning. This is the logic-level substitute for a
 * headless-browser smoke test (no browser binary in this environment).
 */

type Handler = (e: Record<string, unknown>) => void;

const windowHandlers = new Map<string, Handler[]>();
let rafCallback: ((t: number) => void) | null = null;
let canvasMouseDown: Handler | null = null;

function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop) {
      if (prop === "measureText") return () => ({ width: 120 });
      if (prop === "createLinearGradient" || prop === "createRadialGradient") {
        return () => ({ addColorStop: () => undefined });
      }
      if (prop in t) return t[prop as string];
      return () => undefined;
    },
    set(t, prop, value) {
      t[prop as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function fakeCanvas(): HTMLCanvasElement {
  return {
    getContext: () => fakeContext(),
    addEventListener: (type: string, fn: Handler) => {
      if (type === "mousedown") canvasMouseDown = fn;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 }),
  } as unknown as HTMLCanvasElement;
}

beforeAll(() => {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: (type: string, fn: Handler) => {
      const list = windowHandlers.get(type) ?? [];
      list.push(fn);
      windowHandlers.set(type, list);
    },
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: (t: number) => void) => {
    rafCallback = cb;
    return 1;
  };
});

function keyDown(key: string): void {
  for (const fn of windowHandlers.get("keydown") ?? []) {
    fn({ key, repeat: false, preventDefault: () => undefined });
  }
}
function keyUp(key: string): void {
  for (const fn of windowHandlers.get("keyup") ?? []) fn({ key });
}
function click(x: number, y: number): void {
  canvasMouseDown?.({ clientX: x, clientY: y });
}

describe("entry path: prep -> fight -> learning -> prep", () => {
  it("plays a full loop: choose 3, door, fight, death, learning, win", () => {
    const game = new Game(fakeCanvas(), () => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = game as any;
    game.start();

    let now = 0;
    const step = (seconds: number) => {
      const frames = Math.round(seconds * 60);
      for (let i = 0; i < frames; i++) {
        now += 1000 / 60;
        const cb = rafCallback;
        rafCallback = null;
        cb?.(now);
      }
    };

    // Loads into the prep room, player standing on the floor (no spawn trap).
    step(0.5);
    expect(g.screen).toBe("prep");
    expect(g.player.grounded).toBe(true);
    expect(g.generation).toBe(1);

    // Door refuses with fewer than 3 power-ups.
    click(878, 400);
    step(0.1);
    expect(g.screen).toBe("prep");

    // Choose 3 pedestals by clicking them.
    click(140, 378); step(0.05);
    click(255, 378); step(0.05);
    click(370, 378); step(0.05);
    expect(g.selected).toHaveLength(3);

    // A 4th pick is refused.
    click(485, 378); step(0.05);
    expect(g.selected).toHaveLength(3);

    // Door now opens into the fight.
    click(878, 400);
    step(0.1);
    expect(g.screen).toBe("fight");
    expect(g.bossHp).toBe(480);
    expect(g.playerHp).toBe(g.stats.maxHp);

    // Movement works.
    const startX = g.player.x;
    keyDown("d");
    step(0.5);
    keyUp("d");
    expect(g.player.x).toBeGreaterThan(startX + 60);

    // Slash damages the boss (teleport into range during its intro).
    g.player.x = g.boss.x - 70;
    g.player.facing = 1;
    keyDown("e");
    step(0.1);
    keyUp("e");
    expect(g.bossHp).toBeLessThan(480);

    // Death -> learning screen, boss evolves to generation 2.
    g.playerHp = 5;
    g.iframes = 0;
    g.dashTimer = 0;
    expect(g.damagePlayer(50, "sweep")).toBe(true);
    step(1.8);
    expect(g.screen).toBe("learning");
    expect(g.generation).toBe(2);
    expect(g.learning.observations.length).toBeGreaterThan(0);
    // Move-prediction logging ran during the fight and is reported.
    expect(g.learning.prediction.totalSamples).toBeGreaterThan(0);
    expect(g.predictionDataset.length).toBe(g.learning.prediction.totalSamples);
    expect(g.learning.prediction.insight.length).toBeGreaterThan(0);

    // Enter returns to the prep room with the loadout kept for editing.
    keyDown("Enter");
    step(0.1);
    keyUp("Enter");
    expect(g.screen).toBe("prep");
    expect(g.selected).toHaveLength(3);

    // Second attempt: win -> learning again, wins/generation advance.
    click(878, 400);
    step(0.1);
    expect(g.screen).toBe("fight");
    g.bossHp = 5;
    g.player.x = g.boss.x - 70;
    g.player.facing = 1;
    keyDown("e");
    step(0.1);
    keyUp("e");
    expect(g.bossHp).toBe(0);
    step(1.8);
    expect(g.screen).toBe("learning");
    expect(g.wins).toBe(1);
    expect(g.generation).toBe(3);
  });
});
