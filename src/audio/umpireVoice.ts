import type { SettingsState } from "../core/types";

export class UmpireVoice {
  private preferredVoice: SpeechSynthesisVoice | null = null;

  constructor(private settings: SettingsState) {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const pick = () => {
        const vs = window.speechSynthesis.getVoices();
        if (!vs.length) return;
        this.preferredVoice =
          vs.find((v) => /en[-_](GB|US|AU)/i.test(v.lang) && /(Daniel|Samantha|Karen|Google UK|Natural)/i.test(v.name)) ||
          vs.find((v) => /^en/i.test(v.lang)) || vs[0];
      };
      pick();
      window.speechSynthesis.onvoiceschanged = pick;
    }
  }

  public speak(text: string, rate = 1.06, pitch = 1.0): void {
    const s = this.settings;
    if (typeof window === "undefined" || !("speechSynthesis" in window) || s.muted || !s.umpireVoice || s.voiceVol <= 0.01) return;
    try {
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      if (this.preferredVoice) utt.voice = this.preferredVoice;
      utt.rate = rate; utt.pitch = pitch; utt.volume = Math.min(1, s.masterVol * s.voiceVol);
      window.speechSynthesis.speak(utt);
    } catch { /* ignore unavailable speech synthesis */ }
  }

  public announcePoint(big: string, sub: string, isMatch: boolean): void {
    const b = big.replace(/!/g, "").trim(), s = sub.replace(/–/g, " ").replace(/!/g, "").trim();
    if (isMatch) this.speak(s, 1.0, 1.04);
    else if (/^(ACE|Out|Double fault|Fault|Let)$/i.test(b)) this.speak(`${b}. ${s}`, 1.08, 1.02);
    else this.speak(s, 1.06, 1.0);
  }

  public announceCall(call: string): void { this.speak(call, 1.12, 1.02); }
}
