import type { PlayerSlot, PlayerState } from "../core/types";
import { escHtml } from "./hud";

interface ChatMessage { id: number; sender: "me" | "peer"; senderSlot: PlayerSlot | "spec"; name: string; text: string; quick: boolean; ts: number; }
interface ActiveBubble { name: string; text: string; quick: boolean; until: number; }
interface ChatHooks {
  onSend: (text: string, quick: boolean) => boolean;
  onSound: (isRemote: boolean) => void;
  getMyName: () => string;
  getPeerName: () => string;
  getMySlot?: () => PlayerSlot | "spec";
  isLanReady: () => boolean;
  isLiveLanMatch: () => boolean;
}

const MATCH_QUICK_CHATS = [{ key: "1", text: "Nice shot!" }, { key: "2", text: "What a save!" }, { key: "3", text: "Close one!" }, { key: "4", text: "GG!" }];
const LOBBY_QUICK_CHATS = ["Ready!", "Let's play!", "Nice shot!", "GG!"];
const POST_QUICK_CHATS = ["GG!", "Rematch?", "Close one!", "What a match!"];

export const CHAT_MAX_LEN = 160;
export const CHAT_COOLDOWN_MS = 350;
const MAX_HISTORY = 60, FEED_FADE_MS = 6500, BUBBLE_LIFE_MS = 3400;

export const sanitizeChatText = (raw: string): string =>
  String(raw || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CHAT_MAX_LEN);

function bindInputKeys(input: HTMLInputElement, onEnter: () => void, onEsc: () => void): void {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onEnter(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onEsc(); }
  });
}

export class ChatController {
  public messages: ChatMessage[] = [];
  public muted = false;
  public isOpen = false;
  public unread = 0;

  private nextId = 1;
  private lastSendMs = -9999;
  private lastActivityMs = 0;
  private fadeTimer = 0;
  private bubbles: Array<ActiveBubble | null> = [null, null, null, null];
  private _proj = { x: 0, y: 0, visible: false };

  private hudRoot: HTMLElement | null = null;
  private hudFeed: HTMLElement | null = null;
  private hudInput: HTMLInputElement | null = null;
  private hudTitle: HTMLElement | null = null;
  private hudMuteBtn: HTMLButtonElement | null = null;
  private hudUnreadBadge: HTMLElement | null = null;
  private bubbleEls: Array<HTMLElement | null> = [null, null, null, null];
  private embeddedHost: HTMLElement | null = null;
  private embeddedFeed: HTMLElement | null = null;
  private embeddedMuteBtn: HTMLButtonElement | null = null;

  constructor(private hooks: ChatHooks) { this.bindHud(); }

  private bindHud(): void {
    if (typeof document === "undefined") return;
    const byId = (id: string) => document.getElementById(id);
    this.hudRoot = byId("chatHud"); this.hudFeed = byId("chatHudFeed");
    this.hudInput = byId("chatHudInput") as HTMLInputElement | null;
    this.hudTitle = byId("chatHudTitle");
    this.hudMuteBtn = byId("chatHudMute") as HTMLButtonElement | null;
    this.hudUnreadBadge = byId("chatHudUnread");
    this.bubbleEls = [0, 1, 2, 3].map((i) => byId(`chatBubble${i}`));

    const toggle = byId("chatHudToggle"), close = byId("chatHudClose"), send = byId("chatHudSend");
    if (toggle) toggle.onclick = () => (this.isOpen ? this.closeComposer() : this.openComposer());
    if (close) close.onclick = () => this.closeComposer();
    if (this.hudMuteBtn) this.hudMuteBtn.onclick = () => this.toggleMute();
    if (send) send.onclick = () => this.submitHudInput();
    if (this.hudInput) {
      this.hudInput.maxLength = CHAT_MAX_LEN;
      bindInputKeys(this.hudInput, () => this.submitHudInput(), () => this.closeComposer());
    }

    const quickRow = byId("chatHudQuick");
    if (quickRow) {
      quickRow.innerHTML = MATCH_QUICK_CHATS.map((q, i) => `<button class="chat-qbtn" type="button" data-qidx="${i}"><kbd>${q.key}</kbd><span>${escHtml(q.text)}</span></button>`).join("");
      quickRow.querySelectorAll<HTMLButtonElement>("[data-qidx]").forEach((btn) => {
        btn.onclick = () => { this.sendQuick(Number(btn.dataset.qidx)); this.closeComposer(); };
      });
    }
    this.refreshMuteButtons();
  }

  public toggleMute(): void {
    this.muted = !this.muted;
    if (this.muted) {
      const mySlot = this.hooks.getMySlot?.() ?? 0;
      for (let i = 0; i < 4; i++) if (i !== mySlot) { this.bubbles[i] = null; this.hideBubbleEl(i); }
    } else this.unread = 0;
    this.refreshMuteButtons(); this.renderFeeds();
  }

  private refreshMuteButtons(): void {
    for (const btn of [this.hudMuteBtn, this.embeddedMuteBtn]) {
      if (!btn) continue;
      btn.textContent = this.muted ? "Muted" : "Mute";
      btn.title = this.muted ? "Unmute incoming chat" : "Mute incoming chat";
      btn.setAttribute("aria-pressed", String(this.muted));
      btn.classList.toggle("is-muted", this.muted);
    }
    if (this.hudUnreadBadge) {
      this.hudUnreadBadge.textContent = String(this.unread);
      this.hudUnreadBadge.hidden = this.unread <= 0 || this.isOpen;
    }
  }

  public openComposer(): void {
    if (!this.hooks.isLiveLanMatch()) return;
    this.isOpen = true; this.unread = 0; this.refreshMuteButtons();
    if (this.hudRoot) { this.hudRoot.hidden = false; this.hudRoot.classList.add("open", "active"); }
    this.renderFeeds(); this.hudInput?.focus();
  }

  public closeComposer(): void {
    if (!this.isOpen) return;
    this.isOpen = false; this.hudInput?.blur();
    this.hudRoot?.classList.remove("open");
    this.scheduleHudFade(); this.refreshMuteButtons();
  }

  private submitHudInput(): void {
    if (!this.hudInput) return;
    const text = sanitizeChatText(this.hudInput.value);
    this.hudInput.value = "";
    if (text) this.send(text, false);
    this.closeComposer();
  }

  public sendQuick(index: number): boolean {
    const q = MATCH_QUICK_CHATS[index];
    return q ? this.send(q.text, true) : false;
  }

  public send(rawText: string, quick = false, nowMs = performance.now()): boolean {
    if (!this.hooks.isLanReady()) return false;
    const text = sanitizeChatText(rawText);
    if (!text || nowMs - this.lastSendMs < CHAT_COOLDOWN_MS || !this.hooks.onSend(text, quick)) return false;
    this.lastSendMs = nowMs;
    this.pushMessage("me", this.hooks.getMySlot?.() ?? 0, this.hooks.getMyName() || "You", text, quick, nowMs);
    this.hooks.onSound(false);
    return true;
  }

  public receivePeer(peerName: string, rawText: string, quick = false, nowMs = performance.now(), senderSlot: PlayerSlot | "spec" = 1): void {
    const text = sanitizeChatText(rawText);
    if (!text) return;
    this.pushMessage("peer", senderSlot, peerName || this.hooks.getPeerName() || "Buddy", text, quick, nowMs);
    if (!this.muted) this.hooks.onSound(true);
    else if (!this.isOpen) { this.unread++; this.refreshMuteButtons(); }
  }

  private pushMessage(sender: "me" | "peer", senderSlot: PlayerSlot | "spec", name: string, text: string, quick: boolean, nowMs: number): void {
    this.messages.push({ id: this.nextId++, sender, senderSlot, name, text, quick, ts: nowMs });
    if (this.messages.length > MAX_HISTORY) this.messages.splice(0, this.messages.length - MAX_HISTORY);
    if (sender !== "peer" || !this.muted) {
      this.lastActivityMs = nowMs;
      if (this.hooks.isLiveLanMatch()) {
        if (this.hudRoot) { this.hudRoot.classList.add("active"); this.scheduleHudFade(); }
        if (senderSlot !== "spec") this.bubbles[senderSlot] = { name, text, quick, until: nowMs + BUBBLE_LIFE_MS };
      }
    }
    this.renderFeeds();
  }

  private scheduleHudFade(): void {
    if (typeof window === "undefined") return;
    window.clearTimeout(this.fadeTimer);
    if (this.isOpen) return;
    this.fadeTimer = window.setTimeout(() => { if (!this.isOpen) this.hudRoot?.classList.remove("active"); }, FEED_FADE_MS);
  }

  public clearSession(): void {
    this.messages.length = 0; this.unread = 0; this.lastActivityMs = 0;
    for (let i = 0; i < 4; i++) { this.bubbles[i] = null; this.hideBubbleEl(i); }
    this.closeComposer(); this.refreshMuteButtons(); this.renderFeeds(); this.syncHudVisibility(false);
  }

  public syncHudVisibility(show: boolean): void {
    if (!this.hudRoot) return;
    this.hudRoot.hidden = !show;
    if (!show) { if (this.isOpen) this.closeComposer(); for (let i = 0; i < 4; i++) this.hideBubbleEl(i); return; }
    if (this.hudTitle) this.hudTitle.textContent = `Room Chat · ${this.hooks.getPeerName() || "Online"}`;
    if (this.lastActivityMs > 0 && performance.now() - this.lastActivityMs < FEED_FADE_MS) this.hudRoot.classList.add("active");
  }

  public mountEmbedded(container: HTMLElement | null, context: "lobby" | "post"): void {
    if (!container) { this.unmountEmbedded(); return; }
    if (this.embeddedHost === container && container.dataset.chatCtx === context) { this.renderFeeds(); return; }
    this.embeddedHost = container; container.dataset.chatCtx = context;
    const quicks = context === "lobby" ? LOBBY_QUICK_CHATS : POST_QUICK_CHATS;
    container.innerHTML = `
      <div class="chat-embed">
        <div class="chat-embed-head"><span class="chat-embed-title">Room Chat · ${escHtml(this.hooks.getPeerName() || "Room")}</span><button class="chat-mute-btn" type="button" data-chat-mute>${this.muted ? "Muted" : "Mute"}</button></div>
        <div class="chat-embed-feed" data-chat-feed aria-live="polite"></div>
        <div class="chat-embed-quicks">${quicks.map((q) => `<button class="chat-qbtn" type="button" data-eq="${escHtml(q)}">${escHtml(q)}</button>`).join("")}</div>
        <div class="chat-embed-bar"><input class="chat-input" type="text" data-chat-input maxlength="${CHAT_MAX_LEN}" autocomplete="off" placeholder="Message room…"><button class="chat-send-btn" type="button" data-chat-send>Send</button></div>
      </div>`;

    this.embeddedFeed = container.querySelector<HTMLElement>("[data-chat-feed]");
    this.embeddedMuteBtn = container.querySelector<HTMLButtonElement>("[data-chat-mute]");
    const input = container.querySelector<HTMLInputElement>("[data-chat-input]");
    const sendBtn = container.querySelector<HTMLButtonElement>("[data-chat-send]");
    if (this.embeddedMuteBtn) this.embeddedMuteBtn.onclick = () => this.toggleMute();
    const doSend = () => { if (!input) return; if (this.send(input.value, false)) input.value = ""; input.focus(); };
    if (sendBtn) sendBtn.onclick = doSend;
    if (input) bindInputKeys(input, doSend, () => input.blur());
    container.querySelectorAll<HTMLButtonElement>("[data-eq]").forEach((btn) => { btn.onclick = () => this.send(btn.dataset.eq || "", true); });
    this.refreshMuteButtons(); this.renderFeeds();
  }

  public unmountEmbedded(): void { this.embeddedHost = this.embeddedFeed = this.embeddedMuteBtn = null; }

  private renderMessageRows(maxVisible: number, emptyHint: string): string {
    const visible = this.messages.filter((m) => !(this.muted && m.sender === "peer"));
    const slice = maxVisible > 0 ? visible.slice(-maxVisible) : visible;
    if (!slice.length) return `<div class="chat-empty">${escHtml(emptyHint)}</div>`;
    return slice.map((m) => {
      const cls = m.senderSlot === "spec" ? "spec" : m.sender === "me" || m.senderSlot % 2 === 0 ? "me" : "peer";
      const badge = m.senderSlot === "spec" ? `<span class="chat-spec-tag">SPEC</span>` : "";
      return `<div class="chat-line ${cls}${m.quick ? " quick" : ""}">${badge}<span class="chat-who">${escHtml(m.name)}</span><span class="chat-txt">${escHtml(m.text)}</span></div>`;
    }).join("");
  }

  private renderFeeds(): void {
    if (this.hudFeed) {
      this.hudFeed.innerHTML = this.renderMessageRows(this.isOpen ? 30 : 4, this.muted ? "Chat muted — tap Mute to re-enable." : "Press Enter or T to type, or 1–4 for quick-chat.");
      this.hudFeed.scrollTop = this.hudFeed.scrollHeight;
    }
    if (this.embeddedFeed) {
      this.embeddedFeed.innerHTML = this.renderMessageRows(40, this.muted ? "Incoming chat muted." : "Say hi or tap a quick message below!");
      this.embeddedFeed.scrollTop = this.embeddedFeed.scrollHeight;
    }
  }

  private hideBubbleEl(slot: number): void { const el = this.bubbleEls[slot]; if (el) el.hidden = true; }

  public updateBubbles(
    nowMs: number, players: PlayerState[], viewW: number, viewH: number,
    project: (x: number, y: number, z: number, out: { x: number; y: number; visible: boolean }) => void,
  ): void {
    const live = this.hooks.isLiveLanMatch(), mySlot = this.hooks.getMySlot?.() ?? 0;
    for (let i = 0; i < 4; i++) {
      const b = this.bubbles[i], el = this.bubbleEls[i], p = players[i];
      if (!el) continue;
      if (!live || !b || !p || (i !== mySlot && this.muted) || nowMs >= b.until) {
        if (b && nowMs >= b.until) this.bubbles[i] = null;
        el.hidden = true; continue;
      }
      project(p.x, 2.15, p.z, this._proj);
      if (!this._proj.visible) { el.hidden = true; continue; }
      const sx = Math.max(96, Math.min(viewW - 96, this._proj.x)), sy = Math.max(76, Math.min(viewH - 84, this._proj.y));
      const rem = b.until - nowMs;
      if (el.dataset.msg !== b.text) { el.dataset.msg = b.text; el.textContent = b.text; el.classList.toggle("quick", b.quick); }
      el.hidden = false;
      el.style.opacity = (rem < 450 ? Math.max(0, rem / 450) : 1).toFixed(2);
      el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
    }
  }
}
