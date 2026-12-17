import {
  dashSound,
  doorSound,
  eruptionSound,
  hitBossSound,
  hurtSound,
  phase2Sound,
  potionSound,
  slashSound,
} from "./assets";

/**
 * Tiny sound bank over HTMLAudioElement + embedded data URIs (CC0 Kenney
 * RPG Audio / Impact Sounds — see CREDITS.md). Each play clones the
 * template element so overlapping hits don't cut each other off.
 *
 * Everything is guarded: in non-browser environments (vitest/node) there
 * is no Audio constructor and every method is a no-op. Browsers block
 * audio before a user gesture, so the game calls unlock() from its
 * keydown/mousedown handlers; plays before that are dropped silently.
 */

export type SoundId =
  | "slash"
  | "dash"
  | "door"
  | "potion"
  | "hitBoss"
  | "hurt"
  | "eruption"
  | "phase2";

const SOUNDS: Record<SoundId, { src: string; volume: number }> = {
  slash: { src: slashSound, volume: 0.32 },
  dash: { src: dashSound, volume: 0.28 },
  door: { src: doorSound, volume: 0.45 },
  potion: { src: potionSound, volume: 0.42 },
  hitBoss: { src: hitBossSound, volume: 0.45 },
  hurt: { src: hurtSound, volume: 0.5 },
  eruption: { src: eruptionSound, volume: 0.55 },
  phase2: { src: phase2Sound, volume: 0.6 },
};

export interface PlayOptions {
  /** Multiplier on the sound's base volume (default 1). */
  volumeScale?: number;
  /** Playback rate; <1 = deeper/slower (default ~1 with slight variation). */
  rate?: number;
}

class SoundBank {
  private templates = new Map<SoundId, HTMLAudioElement>();
  private unlocked = false;
  muted = false;

  /** Call from a user-gesture handler (keydown / mousedown). Idempotent. */
  unlock(): void {
    if (this.unlocked || typeof Audio === "undefined") return;
    this.unlocked = true;
    for (const [id, def] of Object.entries(SOUNDS) as [SoundId, (typeof SOUNDS)[SoundId]][]) {
      try {
        const el = new Audio(def.src);
        el.preload = "auto";
        this.templates.set(id, el);
      } catch {
        // Audio construction blocked: stay silent rather than crash.
      }
    }
  }

  play(id: SoundId, opts: PlayOptions = {}): void {
    if (this.muted || !this.unlocked) return;
    const template = this.templates.get(id);
    if (!template) return;
    try {
      const el = template.cloneNode() as HTMLAudioElement;
      const def = SOUNDS[id];
      el.volume = Math.min(1, Math.max(0, def.volume * (opts.volumeScale ?? 1)));
      // Slight rate jitter so repeated hits don't sound machine-identical.
      el.playbackRate = opts.rate ?? 0.96 + Math.random() * 0.08;
      const result = el.play() as unknown as Promise<void> | undefined;
      result?.catch(() => undefined); // autoplay refusal etc.: ignore
    } catch {
      // Never let a sound effect break the game loop.
    }
  }

  /** Toggle mute; returns the new muted state. */
  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }
}

export const sounds = new SoundBank();
