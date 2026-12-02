import * as THREE from "three";

const sharedPbrMats: Record<"fs" | "ds", THREE.MeshStandardMaterial | null> = { fs: null, ds: null };
const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _nMat = new THREE.Matrix3();

function getVertexPbrMaterial(doubleSided: boolean): THREE.MeshStandardMaterial {
  const key = doubleSided ? "ds" : "fs";
  if (sharedPbrMats[key]) return sharedPbrMats[key]!;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, side: doubleSided ? THREE.DoubleSide : THREE.FrontSide });
  mat.name = doubleSided ? "Shared_VertexPBR_DS" : "Shared_VertexPBR_FS";
  mat.userData.sharedVertexPbr = true;
  mat.customProgramCacheKey = () => (doubleSided ? "vertex_pbr_ds_v1" : "vertex_pbr_fs_v1");
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <color_pars_vertex>", "#include <color_pars_vertex>\nattribute vec2 aPbr;\nvarying vec2 vPbr;").replace("#include <color_vertex>", "#include <color_vertex>\nvPbr = aPbr;");
    s.fragmentShader = s.fragmentShader.replace("#include <color_pars_fragment>", "#include <color_pars_fragment>\nvarying vec2 vPbr;").replace("#include <roughnessmap_fragment>", "float roughnessFactor = vPbr.x;").replace("#include <metalnessmap_fragment>", "float metalnessFactor = vPbr.y;");
  };
  return (sharedPbrMats[key] = mat);
}

export const baseMatName = (mat: THREE.Material) => (mat.name || "").replace(/\.\d+$/, "");

export function forEachMaterial(root: THREE.Object3D, fn: (mat: THREE.Material) => void): void {
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const raw = (o as THREE.Mesh).material;
    if (Array.isArray(raw)) raw.forEach((m) => m && fn(m));
    else if (raw) fn(raw);
  });
}

export function downgradeNoopPhysicalMaterials(root: THREE.Object3D): void {
  const map = new Map<THREE.Material, THREE.Material>();
  const convert = (mat: THREE.Material): THREE.Material => {
    if (map.has(mat)) return map.get(mat)!;
    const p = mat as THREE.MeshPhysicalMaterial;
    if (!p.isMeshPhysicalMaterial) return mat;
    const keep = (p.clearcoat || 0) > 0.001 || !!p.clearcoatMap || (p.transmission || 0) > 0.001 || !!p.transmissionMap ||
      (p.sheen || 0) > 0.001 || !!p.sheenColorMap || (p.iridescence || 0) > 0.001 || (p.anisotropy || 0) > 0.001 ||
      (p.dispersion || 0) > 0.001 || (p.thickness || 0) > 0.001;
    if (keep) { map.set(mat, mat); return mat; }
    const std = new THREE.MeshStandardMaterial({
      name: p.name, color: p.color.clone(), roughness: p.roughness, metalness: p.metalness,
      map: p.map, normalMap: p.normalMap, normalScale: p.normalScale.clone(),
      roughnessMap: p.roughnessMap, metalnessMap: p.metalnessMap, aoMap: p.aoMap, aoMapIntensity: p.aoMapIntensity,
      emissive: p.emissive.clone(), emissiveMap: p.emissiveMap, emissiveIntensity: p.emissiveIntensity,
      side: p.side, transparent: p.transparent, opacity: p.opacity, alphaTest: p.alphaTest,
      depthWrite: p.depthWrite, vertexColors: p.vertexColors, flatShading: p.flatShading, envMapIntensity: p.envMapIntensity,
    });
    map.set(mat, std); p.dispose();
    return std;
  };
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const m = o as THREE.Mesh;
    m.material = Array.isArray(m.material) ? m.material.map(convert) : m.material ? convert(m.material) : m.material;
  });
}

interface MergeBucket { pos: number[]; norm: number[]; col: number[]; pbr: number[]; idx: number[]; vertCount: number; cast: boolean; recv: boolean; }
const mkBucket = (): MergeBucket => ({ pos: [], norm: [], col: [], pbr: [], idx: [], vertCount: 0, cast: false, recv: false });

function isMergeable(mat: THREE.Material, preserve?: Set<string>): mat is THREE.MeshStandardMaterial {
  const m = mat as THREE.MeshStandardMaterial & THREE.MeshPhysicalMaterial;
  if (!m?.isMeshStandardMaterial || m.isMeshPhysicalMaterial || preserve?.has(baseMatName(m))) return false;
  if (m.map || m.normalMap || m.roughnessMap || m.metalnessMap || m.aoMap || m.emissiveMap || m.alphaMap) return false;
  if (m.transparent || m.alphaTest > 0 || m.opacity < 0.999) return false;
  return !(m.emissiveIntensity > 0 && (m.emissive.r > 0.001 || m.emissive.g > 0.001 || m.emissive.b > 0.001));
}

function appendRange(b: MergeBucket, geo: THREE.BufferGeometry, mat: THREE.MeshStandardMaterial, rel: THREE.Matrix4, start: number, count: number, cast: boolean, recv: boolean): void {
  const posA = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!posA) return;
  const normA = geo.attributes.normal as THREE.BufferAttribute | undefined, colA = geo.attributes.color as THREE.BufferAttribute | undefined, index = geo.index;
  const end = Math.min(index ? index.count : posA.count, start + count);
  if (end <= start) return;
  const flip = rel.determinant() < 0;
  _nMat.getNormalMatrix(rel);
  const { r: cr, g: cg, b: cb } = mat.color;
  if (cast) b.cast = true; if (recv) b.recv = true;
  const remap = new Map<number, number>();
  const addV = (si: number): number => {
    const ex = remap.get(si); if (ex !== undefined) return ex;
    _v.fromBufferAttribute(posA, si).applyMatrix4(rel); b.pos.push(_v.x, _v.y, _v.z);
    if (normA) { _n.fromBufferAttribute(normA, si).applyMatrix3(_nMat).normalize(); b.norm.push(_n.x, _n.y, _n.z); } else b.norm.push(0, 1, 0);
    if (colA) b.col.push(colA.getX(si) * cr, colA.getY(si) * cg, colA.getZ(si) * cb); else b.col.push(cr, cg, cb);
    b.pbr.push(mat.roughness, mat.metalness);
    const dst = b.vertCount++; remap.set(si, dst); return dst;
  };
  for (let i = start; i + 2 < end; i += 3) {
    const a = addV(index ? index.getX(i) : i), bb = addV(index ? index.getX(i + 1) : i + 1), c = addV(index ? index.getX(i + 2) : i + 2);
    flip ? b.idx.push(a, c, bb) : b.idx.push(a, bb, c);
  }
}

export function mergeUntexturedSubtree(
  root: THREE.Object3D,
  opts?: { preserveMats?: Set<string>; preserveNodes?: Set<string>; stopAtNodes?: Set<THREE.Object3D>; label?: string }
): void {
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert(), rel = new THREE.Matrix4();
  const fs = mkBucket(), ds = mkBucket(), toRemove: THREE.Object3D[] = [];
  let merged = 0;

  const visit = (node: THREE.Object3D): void => {
    if ((node !== root && opts?.stopAtNodes?.has(node)) || opts?.preserveNodes?.has(node.name)) return;
    if ((node as THREE.Mesh).isMesh) {
      const mesh = node as THREE.Mesh, geo = mesh.geometry as THREE.BufferGeometry;
      if (geo?.attributes.position) {
        rel.multiplyMatrices(rootInv, mesh.matrixWorld);
        const total = geo.index ? geo.index.count : geo.attributes.position.count;
        if (Array.isArray(mesh.material)) {
          const remG: Array<{ start: number; count: number; materialIndex: number }> = [], remM: THREE.Material[] = [], miMap = new Map<number, number>();
          let any = false;
          for (const g of geo.groups) {
            const mi = g.materialIndex ?? 0, mat = mesh.material[mi];
            if (isMergeable(mat, opts?.preserveMats)) {
              appendRange(mat.side === THREE.DoubleSide ? ds : fs, geo, mat, rel, g.start, g.count, mesh.castShadow, mesh.receiveShadow);
              any = true; merged++;
            } else {
              let nmi = miMap.get(mi);
              if (nmi === undefined) { nmi = remM.length; miMap.set(mi, nmi); remM.push(mat); }
              remG.push({ start: g.start, count: g.count, materialIndex: nmi });
            }
          }
          if (any) {
            if (!remG.length) toRemove.push(mesh);
            else {
              const cg = geo.clone(); cg.clearGroups(); remG.forEach((g) => cg.addGroup(g.start, g.count, g.materialIndex));
              mesh.geometry = cg; mesh.material = remM.length === 1 ? remM[0] : remM;
            }
          }
        } else if (mesh.material && isMergeable(mesh.material, opts?.preserveMats)) {
          appendRange(mesh.material.side === THREE.DoubleSide ? ds : fs, geo, mesh.material, rel, 0, total, mesh.castShadow, mesh.receiveShadow);
          merged++; toRemove.push(mesh);
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) visit(node.children[i]);
  };
  visit(root);
  if (!merged) return;

  for (const obj of toRemove) {
    if (!obj.children.length && obj.parent) obj.parent.remove(obj);
    else if (obj.parent) {
      const h = new THREE.Group(); h.name = obj.name; h.position.copy(obj.position); h.quaternion.copy(obj.quaternion); h.scale.copy(obj.scale);
      while (obj.children.length) h.add(obj.children[0]);
      obj.parent.add(h); obj.parent.remove(obj);
    }
  }
  if (!opts?.stopAtNodes) {
    const prune = (n: THREE.Object3D) => {
      for (let i = n.children.length - 1; i >= 0; i--) {
        const ch = n.children[i]; prune(ch);
        if (!(ch as THREE.Mesh).isMesh && !ch.children.length && !opts?.preserveNodes?.has(ch.name)) n.remove(ch);
      }
    };
    prune(root);
  }
  const tag = opts?.label || root.name || "Static";
  for (const [b, isDs, suf] of [[fs, false, "FS"], [ds, true, "DS"]] as Array<[MergeBucket, boolean, string]>) {
    if (!b.idx.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(b.norm, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
    g.setAttribute("aPbr", new THREE.Float32BufferAttribute(b.pbr, 2));
    g.setIndex(b.idx); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, getVertexPbrMaterial(isDs));
    m.name = `${tag}_Merged${suf}`; m.castShadow = b.cast; m.receiveShadow = b.recv;
    root.add(m);
  }
}

export function createInstancedPropMeshes(
  template: THREE.Object3D,
  instances: Array<{ x: number; y: number; z: number; rx?: number; ry?: number; rz?: number; scale?: number }>,
  opts?: { castShadow?: boolean; receiveShadow?: boolean; dynamic?: boolean }
): THREE.InstancedMesh[] {
  template.updateMatrixWorld(true);
  const invRoot = template.matrixWorld.clone().invert(), rel = new THREE.Matrix4(), finalMat = new THREE.Matrix4();
  const dummy = new THREE.Object3D(); dummy.rotation.order = "YXZ";
  const out: THREE.InstancedMesh[] = [];
  template.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const mesh = o as THREE.Mesh;
    rel.multiplyMatrices(invRoot, mesh.matrixWorld);
    const cloneM = (m: THREE.Material) => (m.userData?.sharedVertexPbr ? m : m.clone());
    const mat = Array.isArray(mesh.material) ? mesh.material.map(cloneM) : cloneM(mesh.material);
    const im = new THREE.InstancedMesh(mesh.geometry, mat, instances.length);
    im.name = `${mesh.name}_Instanced`;
    im.castShadow = opts?.castShadow ?? mesh.castShadow;
    im.receiveShadow = opts?.receiveShadow ?? mesh.receiveShadow;
    if (opts?.dynamic) { im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.frustumCulled = false; }
    instances.forEach((tr, i) => {
      dummy.position.set(tr.x, tr.y, tr.z); dummy.rotation.set(tr.rx || 0, tr.ry || 0, tr.rz || 0);
      dummy.scale.setScalar(tr.scale ?? 1); dummy.updateMatrix();
      im.setMatrixAt(i, finalMat.multiplyMatrices(dummy.matrix, rel));
    });
    im.instanceMatrix.needsUpdate = true; im.userData.localRelMatrix = rel.clone(); out.push(im);
  });
  return out;
}

export function freezeStaticMatrices(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((o) => { o.matrixAutoUpdate = false; });
}
