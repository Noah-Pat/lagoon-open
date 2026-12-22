import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { RacketId } from "../core/types";
import { downgradeNoopPhysicalMaterials, mergeUntexturedSubtree } from "./meshOptimize";

export type ModelKey =
  | "player" | "accessories"
  | "racket_classic" | "racket_coral" | "racket_carbon" | "racket_gold" | "racket_flame"
  | "umpire_chair" | "bench_umbrella" | "palm_tree" | "scoreboard_led" | "pier_lantern"
  | "floodlight_tower" | "sailboat" | "lighthouse" | "ball_basket" | "lagoon_trophy"
  | "coral_cove_arch" | "emerald_pavilion" | "islands" | "flora" | "crowd";

interface ModelCatalog {
  player: THREE.Group;
  accessories: Map<string, THREE.Object3D>;
  rackets: Partial<Record<RacketId, THREE.Group>> & { classic: THREE.Group; coral: THREE.Group };
  props: {
    umpire_chair: THREE.Group; bench_umbrella: THREE.Group; palm_tree: THREE.Group; scoreboard_led: THREE.Group;
    pier_lantern: THREE.Group; floodlight_tower: THREE.Group; sailboat: THREE.Group; lighthouse: THREE.Group;
    ball_basket?: THREE.Group; lagoon_trophy?: THREE.Group;
  };
  venues: { coral_cove_arch?: THREE.Group; emerald_pavilion?: THREE.Group };
  env: { islands: THREE.Group; flora: THREE.Group; crowd: THREE.Group };
}

const MODEL_SPECS: Array<[ModelKey, string, boolean]> = [
  ["player", "./models/characters/tennis_player.glb", true],
  ["accessories", "./models/characters/accessories.glb", true],
  ["racket_classic", "./models/rackets/racket_classic.glb", true],
  ["racket_coral", "./models/rackets/racket_coral.glb", true],
  ["umpire_chair", "./models/props/umpire_chair.glb", true],
  ["bench_umbrella", "./models/props/bench_umbrella.glb", true],
  ["palm_tree", "./models/props/palm_tree.glb", true],
  ["scoreboard_led", "./models/props/scoreboard_led.glb", true],
  ["pier_lantern", "./models/props/pier_lantern.glb", true],
  ["floodlight_tower", "./models/props/floodlight_tower.glb", true],
  ["sailboat", "./models/props/sailboat.glb", true],
  ["lighthouse", "./models/props/lighthouse.glb", true],
  ["islands", "./models/env/islands.glb", true],
  ["flora", "./models/env/flora.glb", true],
  ["crowd", "./models/env/crowd.glb", true],
  ["racket_carbon", "./models/rackets/racket_carbon.glb", false],
  ["racket_gold", "./models/rackets/racket_gold.glb", false],
  ["racket_flame", "./models/rackets/racket_flame.glb", false],
  ["ball_basket", "./models/props/ball_basket.glb", false],
  ["lagoon_trophy", "./models/props/lagoon_trophy.glb", false],
  ["coral_cove_arch", "./models/venues/coral_cove_arch.glb", false],
  ["emerald_pavilion", "./models/venues/emerald_pavilion.glb", false],
];
const URL_BY_KEY = new Map<ModelKey, string>(MODEL_SPECS.map(([k, u]) => [k, u]));

const STATIC_MERGE: Record<string, { mats?: Set<string>; nodes?: Set<string> }> = {
  umpire_chair: {}, bench_umbrella: { mats: new Set(["Mat_CanopyA"]) }, palm_tree: {},
  scoreboard_led: { nodes: new Set(["LED_Screen"]) }, pier_lantern: { mats: new Set(["Mat_LanternGlow"]) },
  floodlight_tower: { mats: new Set(["Mat_FloodGlow"]) }, sailboat: {}, lighthouse: { mats: new Set(["Mat_LampGlow"]) },
  ball_basket: {}, coral_cove_arch: { mats: new Set(["Mat_VenueLampGlow"]) }, emerald_pavilion: { mats: new Set(["Mat_VenueLampGlow"]) },
};

export function cloneWithFreshMaterials(root: THREE.Object3D): THREE.Group {
  const copy = root.clone(true) as THREE.Group, matMap = new Map<THREE.Material, THREE.Material>();
  const cloneMat = (m: THREE.Material) => m.userData?.sharedVertexPbr ? m : (matMap.get(m) ?? (matMap.set(m, m.clone()), matMap.get(m)!));
  copy.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const m = o as THREE.Mesh; m.castShadow = m.receiveShadow = true;
    m.material = Array.isArray(m.material) ? m.material.map(cloneMat) : m.material ? cloneMat(m.material) : m.material;
  });
  return copy;
}

export class AssetManager {
  public models!: ModelCatalog;
  private loader = new GLTFLoader();
  private loaded = new Map<ModelKey, THREE.Group>();
  private inflight = new Map<ModelKey, Promise<THREE.Group>>();
  private accessories = new Map<string, THREE.Object3D>();
  private prefetchStarted = false;

  private loadOne(key: ModelKey): Promise<THREE.Group> {
    if (this.loaded.has(key)) return Promise.resolve(this.loaded.get(key)!);
    if (this.inflight.has(key)) return this.inflight.get(key)!;
    const url = URL_BY_KEY.get(key);
    if (!url) return Promise.reject(new Error(`Unknown 3D asset "${key}"`));

    const prom = this.loader.loadAsync(url)
      .catch((e) => { this.inflight.delete(key); throw new Error(`Failed to load 3D asset "${key}" (${url}): ${e instanceof Error ? e.message : String(e)}`); })
      .then((gltf) => {
        const root = gltf.scene;
        root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = o.receiveShadow = true; } });
        downgradeNoopPhysicalMaterials(root);
        const cfg = STATIC_MERGE[key];
        if (cfg) mergeUntexturedSubtree(root, { preserveMats: cfg.mats, preserveNodes: cfg.nodes, label: key });
        else if (key.startsWith("racket_")) mergeUntexturedSubtree(root, { label: key });
        if (key === "accessories") {
          root.children.forEach((c) => this.accessories.set(c.name, c));
          root.traverse((o) => { if (/^(Hair_|Hat_)/.test(o.name) && !this.accessories.has(o.name)) this.accessories.set(o.name, o); });
        }
        this.loaded.set(key, root); this.inflight.delete(key);
        if (this.models) {
          if (key.startsWith("racket_")) this.models.rackets[key.slice(7) as RacketId] = root;
          else if (key === "ball_basket" || key === "lagoon_trophy") this.models.props[key] = root;
          else if (key === "coral_cove_arch" || key === "emerald_pavilion") this.models.venues[key] = root;
        }
        return root;
      });
    this.inflight.set(key, prom);
    return prom;
  }

  public async loadAll(onProgress?: (pct: number, label: string) => void, extraEssential: ModelKey[] = []): Promise<void> {
    const keys = [...new Set<ModelKey>([...MODEL_SPECS.filter((s) => s[2]).map((s) => s[0]), ...extraEssential.filter((k) => URL_BY_KEY.has(k))])];
    let done = 0;
    await Promise.all(keys.map(async (k) => { await this.loadOne(k); onProgress?.(++done / keys.length, k.replace(/_/g, " ")); }));
    const g = (k: ModelKey) => this.loaded.get(k);
    this.models = {
      player: g("player")!, accessories: this.accessories,
      rackets: { classic: g("racket_classic")!, coral: g("racket_coral")!, carbon: g("racket_carbon"), gold: g("racket_gold"), flame: g("racket_flame") },
      props: {
        umpire_chair: g("umpire_chair")!, bench_umbrella: g("bench_umbrella")!, palm_tree: g("palm_tree")!, scoreboard_led: g("scoreboard_led")!,
        pier_lantern: g("pier_lantern")!, floodlight_tower: g("floodlight_tower")!, sailboat: g("sailboat")!, lighthouse: g("lighthouse")!,
        ball_basket: g("ball_basket"), lagoon_trophy: g("lagoon_trophy"),
      },
      venues: { coral_cove_arch: g("coral_cove_arch"), emerald_pavilion: g("emerald_pavilion") },
      env: { islands: g("islands")!, flora: g("flora")!, crowd: g("crowd")! },
    };
  }

  public ensureModel(key: ModelKey): Promise<THREE.Group> { return this.loadOne(key); }

  public prefetchDeferred(): void {
    if (this.prefetchStarted) return;
    this.prefetchStarted = true;
    const queue = MODEL_SPECS.filter(([k, , ess]) => !ess && !this.loaded.has(k)).map(([k]) => k);
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    let idx = 0;
    const next = () => {
      if (idx >= queue.length) return;
      const run = () => { const k = queue[idx++]; if (k) this.loadOne(k).catch(() => {}).finally(() => setTimeout(next, 60)); };
      ric ? ric(run, { timeout: 1200 }) : setTimeout(run, 120);
    };
    setTimeout(next, 350);
  }
}
