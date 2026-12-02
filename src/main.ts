import "./styles/main.css";
import { isValidRoomCode, normalizeRoomCode } from "./core/constants";
import type { PlayerSlot, SpectatorCamMode } from "./core/types";
import { SoundEngine } from "./audio/soundEngine";
import { TropicalMusicEngine } from "./audio/music";
import { UmpireVoice } from "./audio/umpireVoice";
import { loadCareer, loadSettings, saveSettings } from "./game/career";
import { GameEngine } from "./game/engine";
import { InputController } from "./input/controls";
import { MultiplayerController } from "./net/session";
import { AssetManager } from "./render/assets";
import { GameRenderer } from "./render/renderer";
import { ChatController } from "./ui/chat";
import { $, escHtml, HudController } from "./ui/hud";
import { MenuController } from "./ui/menus";

async function boot() {
  const cv = $<HTMLCanvasElement>("court");
  const career = loadCareer(), settings = loadSettings(), hud = new HudController();
  const assets = new AssetManager();

  try {
    const rk = career.avatar.racket;
    const extra = rk && rk !== "classic" && rk !== "coral" ? ([`racket_${rk}`] as const) : [];
    await assets.loadAll((pct, label) => hud.setBootProgress(pct, label), [...extra]);
  } catch (err) {
    hud.hideBootLoader();
    $("card").innerHTML = `<h1>3D Assets Unavailable</h1><p class="lede">Lagoon Open could not load its bundled 3D models. Ensure the game is built and served over HTTP.</p><p class="note">${escHtml(err instanceof Error ? err.message : String(err))}</p>`;
    $("overlay").hidden = false;
    return;
  }
  hud.hideBootLoader();
  assets.prefetchDeferred();

  let renderer: GameRenderer;
  try { renderer = new GameRenderer(cv, assets, settings.qualityIdx); } catch {
    $("card").innerHTML = `<h1>WebGL2 Required</h1><p class="lede">Lagoon Open's Three.js engine needs WebGL2 (Chrome, Edge, Firefox, or Safari).</p>`;
    $("overlay").hidden = false;
    return;
  }

  const sfx = new SoundEngine(settings), music = new TropicalMusicEngine(sfx, settings), umpire = new UmpireVoice(settings);
  let engine!: GameEngine, net!: MultiplayerController, menus!: MenuController, chat!: ChatController;

  const syncScoreHud = () => {
    const [t0, t1] = engine.getTeamNames();
    hud.updateScoreHud(engine.game, t1, engine.game.mode === "net" ? t0 : undefined, net.mode === "online" ? `ROOM ${net.roomCode || ""}`.trim() : "LAN");
  };

  const syncHint = () => {
    const g = engine.game, isNet = g.mode === "net";
    const srvSlot = (g.config.discipline === "doubles" ? g.serverSlot : g.server) as PlayerSlot;
    const serverName = isNet ? net.getSlotName((net.isMirroredView ? srvSlot ^ 1 : srvSlot) as PlayerSlot) : engine.getOppName();
    hud.setHint(g, engine.getOppName(), !!input.wii.dev, input.gamepad.connected, input.touchy, engine.training, {
      isSpectator: net.isSpectator, myFocusSlot: net.localFocusSlot, serverName,
    });
  };

  const syncSpectatorBar = () => {
    const g = engine.game;
    const vis = net.isSpectator && g.mode === "net" && g.phase !== "title" && g.phase !== "matchOver";
    hud.updateSpectatorBar(vis, net.spectatorCamMode, net.spectatorFollowSlot, net.getSpectators().length, net.getSlotName(net.spectatorFollowSlot));
  };

  const togglePauseMenu = (allowEnd = false) => {
    const g = engine.game;
    if (g.phase === "title" || (!allowEnd && (g.phase === "matchOver" || g.phase === "trainOver"))) return;
    if (g.phase === "customizer") { menus.showTitle(); return; }
    if (g.mode === "net") { if (menus.isOverlayOpen()) menus.closeOverlay(); else menus.showNetMenu(); return; }
    if (g.paused) { g.paused = false; menus.closeOverlay(); } else menus.showPause();
  };

  const input = new InputController(cv, settings, {
    onSwing: (p, i) => engine.humanSwing(p, i),
    onChargeUpdate: (a, p, i) => hud.updateChargeMeter(a, p, i),
    onArmLobToggle: () => {
      if (engine.game.phase === "rally" || engine.game.phase === "training") {
        engine.game.lobArmed = !engine.game.lobArmed; hud.updateTelemetry(engine.game);
      }
    },
    onPauseToggle: () => togglePauseMenu(false),
    onOverlayConfirm: () => {
      if (engine.game.paused) { engine.game.paused = false; menus.closeOverlay(); }
      else if (engine.game.phase === "title" && !net.transport) { menus.closeOverlay(); engine.startMatch(); }
    },
    onSkipReplay: () => engine.skipBroadcastOverlay(),
    onAudioUnlock: () => { sfx.init(); if (engine.game.phase === "title") music.setMood("menu"); },
    onWiiStatusChange: (c, l, msg) => { hud.updateWiiToolbar(c, l); if (msg) hud.showMsg(msg[0], msg[1], 2400); syncHint(); },
    onGamepadStatusChange: (c, l) => {
      hud.updateGamepadToolbar(c, l);
      if (c) hud.showMsg("Gamepad Connected", "A Drive · B Slice · X Drop · Y Lob", 2000);
      syncHint();
    },
    isOverlayOpen: () => menus.isOverlayOpen(),
    isServeReady: () => engine.game.phase === "serveReady",
    isChatOpen: () => chat.isOpen,
    canChat: () => net.connected && net.hasAnyPeer && engine.game.mode === "net",
    onChatOpen: () => chat.openComposer(),
    onChatClose: () => chat.closeComposer(),
    onQuickChat: (slot) => { chat.sendQuick(slot); },
    isSpectator: () => net.isSpectator && engine.game.mode === "net",
    onSpectatorCycleCam: () => { sfx.ui(); net.cycleSpectatorCamera(); },
    isDuo: () => engine.game.mode === "duo" && engine.game.phase !== "title",
    onP2Swing: (p, i) => engine.duoP2Swing(p, i),
    getViewportSize: () => [renderer.W, renderer.H],
    getHandedness: () => career.avatar.handedness,
  });

  engine = new GameEngine(career, settings, renderer, sfx, music, umpire, input, {
    showMsg: (b, s, m) => hud.showMsg(b, s, m),
    feedback: (l, d, c) => {
      if (engine.netCtx === "remote") {
        if (engine.game.mode === "duo") hud.feedback2(l, d, c);
        else net.pushEvent({ k: "fb", a: [l, d || "", !!c], slot: engine.netActorSlot, seq: engine.netActorSeq });
      } else hud.feedback(l, d, c);
    },
    feedback2: (l, d, c) => hud.feedback2(l, d, c),
    updateHud: syncScoreHud,
    updateTrainHud: () => hud.updateTrainHud(engine.training, career, engine.game.mode === "training"),
    updateTelemetry: (mph, isRocket) => {
      if (mph && mph > 20 && net.isHostLive() && !engine.netPredictMode) net.pushEvent({ k: "tel", a: [mph, !!isRocket], seq: engine.netActorSeq });
      if (engine.netCtx !== "remote" || engine.game.mode === "duo") hud.updateTelemetry(engine.game, mph, isRocket);
    },
    updateServeMeter: (v, p) => hud.updateServeMeter(v, p),
    updateServeMeter2: (v, p) => hud.updateServeMeter2(v, p),
    setHint: () => { if (engine.netCtx !== "remote") syncHint(); },
    showEnd: () => menus.showEnd(),
    showTrainEnd: () => menus.showTrainEnd(),
    showTournamentBracket: (ch) => menus.showTournamentBracket(ch),
    showEndlessResult: () => menus.showEndlessResult(),
    updateReplayBanner: (v, l) => hud.updateReplayBanner(v, l),
    updateHawkEyeBanner: (v, ok, cm, ln) => hud.updateHawkEyeBanner(v, ok, cm, ln),
    onNetEvent: (e) => net.pushEvent(e),
    isNetRemoteClient: () => net.isRemoteClient(),
    isNetSpectator: () => net.isSpectator,
    onNetGuestSwing: (p, i) => net.guestSwing(p, i),
    getNetTeamNames: () => net.getLocalTeamNames(),
    getNetSlotAvatars: () => net.getLocalSlotAvatars(),
    getNetSeatKinds: () => net.getSeatKinds(),
    getNetBotRivalId: (slot) => net.getBotRivalId(slot),
    setNetAimNext: (who) => { net.aimNext = who; },
  });

  net = new MultiplayerController(engine, {
    refreshLobby: () => menus.refreshLanLobby(),
    showTitle: () => menus.showTitle(),
    showNetEnd: () => { syncSpectatorBar(); menus.showNetEnd(); },
    showMsg: (b, s, m) => hud.showMsg(b, s, m),
    feedback: (l, d, c) => hud.feedback(l, d, c),
    updateTelemetry: (m, r) => hud.updateTelemetry(engine.game, m, r),
    updateHud: syncScoreHud,
    setHint: syncHint,
    updatePing: (ms) => hud.updatePing(ms),
    updateSpectatorBar: syncSpectatorBar,
    hideOverlayForMatch: () => { menus.closeOverlay(); syncSpectatorBar(); },
    onChat: (name, slot, text, quick) => chat.receivePeer(name, text, quick, undefined, slot),
    onChatReset: () => chat.clearSession(),
  });

  chat = new ChatController({
    onSend: (t, q) => net.sendChat(t, q),
    onSound: (r) => { sfx.init(); sfx.chat(r); },
    getMyName: () => net.myName || "You",
    getPeerName: () => net.getRoomSummaryName(),
    getMySlot: () => (net.isSpectator ? "spec" : net.localFocusSlot),
    isLanReady: () => net.connected && net.hasAnyPeer,
    isLiveLanMatch: () => net.connected && net.hasAnyPeer && engine.game.mode === "net" && !menus.isOverlayOpen(),
  });

  menus = new MenuController(engine, net, hud, chat);

  document.querySelectorAll<HTMLButtonElement>("#specBar [data-scam]").forEach((btn) => {
    btn.onclick = () => {
      sfx.init(); sfx.ui();
      const cam = btn.dataset.scam as SpectatorCamMode;
      if (cam === "follow" && net.spectatorCamMode === "follow") {
        net.setSpectatorCamera("follow", ((net.spectatorFollowSlot + 1) % (engine.game.config.discipline === "doubles" ? 4 : 2)) as PlayerSlot);
      } else net.setSpectatorCamera(cam);
    };
  });
  const specCheerBtn = document.getElementById("specCheerBtn");
  if (specCheerBtn) specCheerBtn.onclick = () => { sfx.init(); if (net.sendSpectatorCheer()) hud.feedback("CHEER!", "Crowd goes wild!"); };
  $("menuBtn").onclick = () => { sfx.init(); sfx.ui(); togglePauseMenu(true); };

  window.addEventListener("resize", () => renderer.resize());
  hud.updateToolbar(settings, engine.getActiveSkyPreset().label);

  const urlRoom = normalizeRoomCode(new URLSearchParams(location.search).get("room") || "");
  if (isValidRoomCode(urlRoom)) menus.openJoinRoomCode(urlRoom); else menus.showTitle();
  void input.connectWii(false);

  let lastTs = 0, fpsFrames = 0, fpsAcc = 0, slowStreak = 0;
  function frame(ts: number) {
    const t = ts * 0.001, dt = Math.min(0.05, lastTs ? t - lastTs : 0.016);
    lastTs = t; engine.game.now = t;
    input.poll(ts);

    if (net.role === "guest" && engine.game.mode === "net") net.guestTick(dt);
    else { if (engine.game.mode === "net") net.hostStep(dt); engine.update(dt); net.hostSendSnapshot(); }

    renderer.render({
      now: t, dt, preset: engine.getActiveSkyPreset(), venueId: engine.game.config.venue, game: engine.game,
      players: engine.players, avatars: engine.getSlotAvatars(), visibleSlots: engine.getVisibleSlots(), ball: engine.ball,
      netHit: engine.netHit, crowdCheer: engine.crowd.cheer, crowdHop: engine.crowd.hop, marks: engine.marks, trail: engine.trail,
      training: engine.training, replay: engine.replay, trophyCeremony: engine.trophyCeremony,
      focusSlot: engine.game.mode === "net" ? net.localFocusSlot : 0, isSpectator: engine.game.mode === "net" && net.isSpectator,
    });
    chat.updateBubbles(ts, engine.players, renderer.W, renderer.H, (x, y, z, out) => renderer.projectWorldToScreen(x, y, z, out));

    fpsFrames++; fpsAcc += dt;
    if (fpsAcc >= 0.75) {
      const fps = Math.round(fpsFrames / fpsAcc), tag = $("fpsTag"), ps = renderer.getPerfStats();
      tag.textContent = `${fps} FPS`;
      tag.dataset.calls = String(ps.calls); tag.dataset.tris = String(ps.triangles);
      tag.dataset.programs = String(ps.programs); tag.dataset.dpr = ps.dpr.toFixed(2);
      tag.title = `${ps.quality} · ${ps.calls} draw calls · ${Math.round(ps.triangles / 1000)}k tris · ${ps.programs} shaders · DPR ${ps.dpr.toFixed(2)}`;
      tag.hidden = false;
      if (fps < 35 && settings.qualityIdx < 2) {
        if (++slowStreak >= 3) {
          settings.qualityIdx++; saveSettings(settings); renderer.setQuality(settings.qualityIdx);
          hud.updateToolbar(settings, engine.getActiveSkyPreset().label); slowStreak = 0;
        }
      } else slowStreak = 0;
      fpsFrames = fpsAcc = 0;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

void boot();
