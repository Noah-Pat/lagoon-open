import type { SettingsState } from "../core/types";
import type { SoundEngine } from "./soundEngine";

type MusicMood = "silent" | "menu" | "rally" | "transition" | "replay" | "victory";
const MIDI = (n: number) => 440 * 2 ** ((n - 69) / 12);
const CHORDS = [
  [53, 57, 60, 64, 67], [52, 55, 59, 62, 67], [50, 53, 57, 60, 64], [48, 52, 55, 59, 62],
  [46, 50, 53, 57, 60], [45, 48, 52, 55, 59], [43, 46, 50, 53, 57], [48, 52, 55, 58, 62],
];
const MENU_MEL: Array<number | null> = [
  76, null, 79, 81, null, 79, 76, null, 74, null, 76, 79, null, 76, 74, null,
  72, null, 74, 76, 79, null, 76, 74, 72, null, null, 69, 72, 74, 76, null,
];
const VICTORY_MEL: Array<number | null> = [72, 76, 79, 84, null, 81, 84, null, 79, 81, 84, 88, null, 86, 84, null];

export class TropicalMusicEngine {
  private mood: MusicMood = "silent";
  private timer: number | null = null;
  private step = 0;
  private nextTime = 0;
  private tension = 0;

  constructor(private sfx: SoundEngine, private settings: SettingsState) {}

  public setMood(nextMood: MusicMood, tension = 0): void {
    this.tension = tension;
    const eff: MusicMood = nextMood === "rally" && !this.settings.rallyMusic ? "silent" : nextMood;
    if (eff === this.mood) return;
    this.mood = eff;
    if (this.mood === "silent") { this.stop(); return; }
    if (!this.sfx.ac || !this.sfx.musicBus || this.timer !== null) return;
    this.nextTime = this.sfx.ac.currentTime + 0.06;
    this.step = 0;
    this.timer = window.setInterval(() => this.schedule(), 70);
  }

  public refreshSettings(): void {
    if (this.mood === "rally" && !this.settings.rallyMusic) { this.mood = "silent"; this.stop(); }
  }

  private stop(): void { if (this.timer !== null) { clearInterval(this.timer); this.timer = null; } }

  private schedule(): void {
    const ac = this.sfx.ac, bus = this.sfx.musicBus;
    if (!ac || !bus || this.settings.muted || this.settings.musicVol <= 0.01 || ac.state !== "running") return;
    const bpm = this.mood === "victory" ? 124 : this.mood === "rally" ? 118 + this.tension * 10 : this.mood === "replay" ? 104 : 110;
    const dur = 30 / bpm;
    while (this.nextTime < ac.currentTime + 0.22) {
      this.triggerStep(ac, bus, this.step, this.nextTime, dur);
      this.nextTime += dur;
      this.step = (this.step + 1) % 64;
    }
  }

  private osc(ac: AudioContext, dst: AudioNode, type: OscillatorType, freq: number, t: number, atk: number, dur: number, vol: number, lpFreq = 0): void {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    if (lpFreq > 0) {
      const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = lpFreq;
      o.connect(lp).connect(g).connect(dst);
    } else o.connect(g).connect(dst);
    o.start(t); o.stop(t + dur + 0.03);
  }

  private triggerStep(ac: AudioContext, bus: GainNode, step: number, t: number, dur: number): void {
    const bar = (step >> 3) % CHORDS.length, beat = step & 7, chord = CHORDS[bar];
    if (beat === 0 || (beat === 3 && this.mood !== "replay")) {
      const vol = this.mood === "transition" ? 0.042 : this.mood === "rally" ? 0.036 : 0.052;
      const len = beat === 0 ? dur * 2.8 : dur * 3.8;
      for (let i = 1; i < chord.length; i++) {
        const f = MIDI(chord[i]);
        this.osc(ac, bus, "sine", f, t, 0.018, len, vol);
        this.osc(ac, bus, "triangle", f * 2, t, 0.005, Math.min(0.18, len), vol * 0.14);
      }
    }
    if (beat === 0 || beat === 5 || (beat === 7 && this.mood !== "transition")) {
      this.osc(ac, bus, "triangle", MIDI(chord[0] - 12 + (beat === 5 ? 7 : 0)), t, 0.012, dur * 1.6, this.mood === "rally" ? 0.14 : 0.11, 320);
    }
    if (this.mood === "menu" || this.mood === "victory" || this.mood === "replay") {
      const seq = this.mood === "victory" ? VICTORY_MEL : MENU_MEL, n = seq[step % seq.length];
      if (n !== null) this.osc(ac, bus, "sine", MIDI(n), t, 0.004, dur * 1.4, this.mood === "victory" ? 0.11 : 0.085);
    } else if (this.mood === "rally" && ((beat & 1) === 0 || this.tension > 0.4)) {
      this.osc(ac, bus, "sine", MIDI(chord[1 + ((step + bar) % 4)] + 12), t, 0.004, dur * 0.9, 0.055 + this.tension * 0.025);
    }
    if (this.mood !== "replay") {
      this.osc(ac, bus, "square", 6400 + Math.random() * 1400, t, 0.002, 0.025, ((beat & 1) === 0 ? 0.024 : 0.012) * 0.35);
    }
  }
}
