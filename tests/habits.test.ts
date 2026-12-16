import { describe, expect, it } from "vitest";
import {
  airTimeRatio,
  emptyHabits,
  sampleDistance,
  summarizeHabits,
  tauntFor,
} from "../src/habits";

describe("habit tracking helpers", () => {
  it("sampleDistance maintains a running average", () => {
    const h = emptyHabits([]);
    sampleDistance(h, 100);
    sampleDistance(h, 200);
    sampleDistance(h, 300);
    expect(h.avgDistance).toBeCloseTo(200);
    expect(h.distanceSamples).toBe(3);
  });

  it("airTimeRatio is air / total, safe at zero", () => {
    const h = emptyHabits([]);
    expect(airTimeRatio(h)).toBe(0);
    h.airTimeSec = 30;
    h.groundTimeSec = 10;
    expect(airTimeRatio(h)).toBeCloseTo(0.75);
  });
});

describe("summarizeHabits", () => {
  it("calls out dash-away habits, no double jump, and cause of death", () => {
    const h = emptyHabits(["damage", "health", "range"]);
    h.durationSec = 40;
    h.dashes = 9;
    h.dashesAwayFromBoss = 8;
    h.dashesTowardBoss = 1;
    h.causeOfDeath = "sweep";
    const lines = summarizeHabits(h).join("\n");
    expect(lines).toMatch(/dash away/);
    expect(lines).toMatch(/without a double jump/);
    expect(lines).toMatch(/ground sweep finished you/);
  });

  it("calls out feint-biting and interrupted heals", () => {
    const h = emptyHabits(["doubleJump", "extraDash", "damage"]);
    h.durationSec = 40;
    h.feintsSeen = 4;
    h.dashedOnFeint = 3;
    h.potionsAttempted = 2;
    h.potionsInterrupted = 1;
    const lines = summarizeHabits(h).join("\n");
    expect(lines).toMatch(/bite on feints/);
    expect(lines).toMatch(/heal within reach/);
  });

  it("always returns at least one observation, capped at six", () => {
    expect(summarizeHabits(emptyHabits([])).length).toBeGreaterThanOrEqual(1);
    const h = emptyHabits(["extraDash", "range", "damage"]);
    h.durationSec = 90;
    h.dashes = 20;
    h.dashesTowardBoss = 18;
    h.dashesDuringTelegraph = 9;
    h.airTimeSec = 60;
    h.groundTimeSec = 30;
    h.doubleJumps = 0;
    h.slashes = 30;
    h.slashHits = 25;
    h.distanceSamples = 300;
    h.avgDistance = 100;
    h.potionsAttempted = 3;
    h.avgPotionDistance = 400;
    expect(summarizeHabits(h).length).toBeLessThanOrEqual(6);
  });
});

describe("tauntFor", () => {
  it("greets a first-timer and reacts to the last attempt", () => {
    expect(tauntFor(null, 1)).toMatch(/Show me/);
    const won = emptyHabits([]);
    won.playerWon = true;
    expect(tauntFor(won, 2)).toMatch(/next one/);
    const noWings = emptyHabits(["damage", "health", "range"]);
    expect(tauntFor(noWings, 2)).toMatch(/floor is mine/);
  });
});
