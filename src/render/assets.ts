import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { RacketId } from "../core/types";
import { downgradeNoopPhysicalMaterials, mergeUntexturedSubtree } from "./meshOptimize";

export type ModelKey =
  | "player"
  | "accessories"
  | "racket_classic"
  | "racket_coral"
  | "racket_carbon"
  | "racket_gold"
  | "racket_flame"
  | "umpire_chair"
  | "bench_umbrella"
  | "palm_tree"
  | "scoreboard_led"
  | "pier_lantern"
  | "floodlight_tower"
  | "sailboat"
  | "lighthouse"
  | "ball_basket"
  | "lagoon_trophy"
  | "coral_cove_arch"
  | "emerald_pavilion";

interface ModelCatalog {
  player: THREE.Group;
  accessories: Map<string, THREE.Object3D>;
  rackets: Partial<Record<RacketId, THREE.Group>> & {
    classic: THREE.Group;
    coral: THREE.Group;
  };
  props: {
    umpire_chair: THREE.Group;
    bench_umbrella: THREE.Group;
    palm_tree: THREE.Group;
    scoreboard_led: THREE.Group;
    pier_lantern: THREE.Group;
    floodlight_tower: THREE.Group;
    sailboat: THREE.Group;
    lighthouse: THREE.Group;
    ball_basket?: THREE.Group;
    lagoon_trophy?: THREE.Group;
  };
  venues: {
    coral_cove_arch?: THREE.Group;
    emerald_pavilion?: THREE.Group;
  };
}

interface ModelSpec {
  key: ModelKey;
  url: string;
  essential: boolean;
}

const MODEL_PATHS: ModelSpec[] = [
  // Essential boot assets visible immediately on Lagoon Pier Title Hub (~2.8 MB raw / ~1.0 MB gzip)
  { key: "player", url: "./models/characters/tennis_player.glb", essential: true },
  { key: "accessories", url: "./models/characters/accessories.glb", essential: true },
  { key: "racket_classic", url: "./models/rackets/racket_classic.glb", essential: true },
  { key: "racket_coral", url: "./models/rackets/racket_coral.glb", essential: true },
  { key: "umpire_chair", url: "./models/props/umpire_chair.glb", essential: true },
  { key: "bench_umbrella", url: "./models/props/bench_umbrella.glb", essential: true },
  { key: "palm_tree", url: "./models/props/palm_tree.glb", essential: true },
  { key: "scoreboard_led", url: "./models/props/scoreboard_led.glb", essential: true },
  { key: "pier_lantern", url: "./models/props/pier_lantern.glb", essential: true },
  { key: "floodlight_tower", url: "./models/props/floodlight_tower.glb", essential: true },
  { key: "sailboat", url: "./models/props/sailboat.glb", essential: true },
  { key: "lighthouse", url: "./models/props/lighthouse.glb", essential: true },

  // Deferred assets (~4.8 MB raw = 63% of total GLB payload): loaded on-demand & silently prefetched after boot
  { key: "racket_carbon", url: "./models/rackets/racket_carbon.glb", essential: false },
  { key: "racket_gold", url: "./models/rackets/racket_gold.glb", essential: false },
  { key: "racket_flame", url: "./models/rackets/racket_flame.glb", essential: false },
  { key: "ball_basket", url: "./models/props/ball_basket.glb", essential: false },
  { key: "lagoon_trophy", url: "./models/props/lagoon_trophy.glb", essential: false },
  { key: "coral_cove_arch", url: "./models/venues/coral_cove_arch.glb", essential: false },
  { key: "emerald_pavilion", url: "./models/venues/emerald_pavilion.glb", essential: false },
];

const MODEL_BY_KEY = new Map<ModelKey, ModelSpec>(MODEL_PATHS.map((m) => [m.key, m]));

const STATIC_MERGE_PRESERVE: Record<string, { mats?: Set<string>; nodes?: Set<string> }> = {
  umpire_chair: {},
  bench_umbrella: { mats: new Set(["Mat_CanopyA"]) },
  palm_tree: {},
  scoreboard_led: { nodes: new Set(["LED_Screen"]) },
  pier_lantern: { mats: new Set(["Mat_LanternGlow"]) },
  floodlight_tower: { mats: new Set(["Mat_FloodGlow"]) },
  sailboat: {},
  lighthouse: { mats: new Set(["Mat_LampGlow"]) },
  ball_basket: {},
  coral_cove_arch: { mats: new Set(["Mat_VenueLampGlow"]) },
  emerald_pavilion: { mats: new Set(["Mat_VenueLampGlow"]) },
};

export function cloneWithFreshMaterials(root: THREE.Object3D): THREE.Group {
  const copy = root.clone(true) as THREE.Group;
  const matMap = new Map<THREE.Material, THREE.Material>();
  const cloneIfMutable = (mat: THREE.Material): THREE.Material => {
    if (mat.userData?.sharedVertexPbr) return mat;
    if (!matMap.has(mat)) matMap.set(mat, mat.clone());
    return matMap.get(mat)!;
  };
  copy.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      if (Array.isArray(m.material)) {
        m.material = m.material.map(cloneIfMutable);
      } else if (m.material) {
        m.material = cloneIfMutable(m.material);
      }
    }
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
    const existing = this.loaded.get(key);
    if (existing) return Promise.resolve(existing);
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const spec = MODEL_BY_KEY.get(key);
    if (!spec) return Promise.reject(new Error(`Unknown 3D asset "${key}"`));

    const prom = this.loader
      .loadAsync(spec.url)
      .catch((err) => {
        this.inflight.delete(key);
        throw new Error(`Failed to load 3D asset "${key}" (${spec.url}): ${err instanceof Error ? err.message : String(err)}`);
      })
      .then((gltf) => {
        const root = gltf.scene;
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });

        // 1. Strip no-op clearcoat=0 MeshPhysicalMaterial shaders -> fast MeshStandardMaterial
        downgradeNoopPhysicalMaterials(root);

        // 2. Merge untextured opaque meshes per static prop/venue & racket into 1-2 PBR draw calls!
        const mergeCfg = STATIC_MERGE_PRESERVE[key];
        if (mergeCfg) {
          mergeUntexturedSubtree(root, {
            preserveMats: mergeCfg.mats,
            preserveNodes: mergeCfg.nodes,
            label: key,
          });
        } else if (key.startsWith("racket_")) {
          // Merge non-clearcoat untextured parts (bumper, grip wrap, skive, strings) while preserving glossy clearcoat frame
          mergeUntexturedSubtree(root, { label: key });
        }

        if (key === "accessories") {
          root.children.forEach((child) => {
            this.accessories.set(child.name, child);
          });
          root.traverse((obj) => {
            if (/^(Hair_|Hat_)/.test(obj.name) && !this.accessories.has(obj.name)) {
              this.accessories.set(obj.name, obj);
            }
          });
        }

        this.loaded.set(key, root);
        this.inflight.delete(key);
        this.assignToCatalog(key, root);
        return root;
      });

    this.inflight.set(key, prom);
    return prom;
  }

  private assignToCatalog(key: ModelKey, root: THREE.Group): void {
    if (!this.models) return;
    if (key === "racket_classic") this.models.rackets.classic = root;
    else if (key === "racket_coral") this.models.rackets.coral = root;
    else if (key === "racket_carbon") this.models.rackets.carbon = root;
    else if (key === "racket_gold") this.models.rackets.gold = root;
    else if (key === "racket_flame") this.models.rackets.flame = root;
    else if (key === "ball_basket") this.models.props.ball_basket = root;
    else if (key === "lagoon_trophy") this.models.props.lagoon_trophy = root;
    else if (key === "coral_cove_arch") this.models.venues.coral_cove_arch = root;
    else if (key === "emerald_pavilion") this.models.venues.emerald_pavilion = root;
  }

  public async loadAll(
    onProgress?: (pct: number, label: string) => void,
    extraEssentialKeys: ModelKey[] = []
  ): Promise<void> {
    const essentialSet = new Set<ModelKey>(
      MODEL_PATHS.filter((m) => m.essential).map((m) => m.key)
    );
    for (const k of extraEssentialKeys) {
      if (MODEL_BY_KEY.has(k)) essentialSet.add(k);
    }
    const keys = [...essentialSet];
    let done = 0;

    await Promise.all(
      keys.map(async (key) => {
        await this.loadOne(key);
        done++;
        if (onProgress) onProgress(done / keys.length, key.replace(/_/g, " "));
      })
    );

    this.models = {
      player: this.loaded.get("player")!,
      accessories: this.accessories,
      rackets: {
        classic: this.loaded.get("racket_classic")!,
        coral: this.loaded.get("racket_coral")!,
        carbon: this.loaded.get("racket_carbon"),
        gold: this.loaded.get("racket_gold"),
        flame: this.loaded.get("racket_flame"),
      },
      props: {
        umpire_chair: this.loaded.get("umpire_chair")!,
        bench_umbrella: this.loaded.get("bench_umbrella")!,
        palm_tree: this.loaded.get("palm_tree")!,
        scoreboard_led: this.loaded.get("scoreboard_led")!,
        pier_lantern: this.loaded.get("pier_lantern")!,
        floodlight_tower: this.loaded.get("floodlight_tower")!,
        sailboat: this.loaded.get("sailboat")!,
        lighthouse: this.loaded.get("lighthouse")!,
        ball_basket: this.loaded.get("ball_basket"),
        lagoon_trophy: this.loaded.get("lagoon_trophy"),
      },
      venues: {
        coral_cove_arch: this.loaded.get("coral_cove_arch"),
        emerald_pavilion: this.loaded.get("emerald_pavilion"),
      },
    };
  }

  /** Loads a deferred model on demand (or resolves immediately if already cached). */
  public ensureModel(key: ModelKey): Promise<THREE.Group> {
    return this.loadOne(key);
  }

  /**
   * Silently streams deferred GLB assets during browser idle slices after Title Hub renders,
   * so venue switches and unlockable rackets feel instant without blocking initial boot.
   */
  public prefetchDeferred(): void {
    if (this.prefetchStarted) return;
    this.prefetchStarted = true;
    const queue = MODEL_PATHS.filter((m) => !m.essential && !this.loaded.has(m.key)).map((m) => m.key);
    let idx = 0;
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
      .requestIdleCallback;

    const scheduleNext = () => {
      if (idx >= queue.length) return;
      const run = () => {
        const key = queue[idx++];
        if (!key) return;
        this.loadOne(key)
          .catch(() => {
            /* non-fatal background prefetch failure; retried on demand */
          })
          .finally(() => {
            setTimeout(scheduleNext, 60);
          });
      };
      if (ric) ric(run, { timeout: 1200 });
      else setTimeout(run, 120);
    };

    setTimeout(scheduleNext, 350);
  }
}
