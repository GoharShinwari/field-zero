import * as THREE from 'three';
import { loadTexture } from './assetLoader';
import { ImpactMaterial, PropMaterialKind } from './config';

export const MaterialId = {
  CONCRETE: 0,
  CONCRETE_INTERIOR: 1,
  WOOD: 2,
  WOOD_INTERIOR: 3,
  METAL: 4,
  METAL_INTERIOR: 5,
  ROOF_TILE: 6,
  PLASTER: 7,
  COBBLESTONE: 8,
  ROOF_SLATE: 9,
  ROOF_MOSS: 10,
  ICE: 11,
  ICE_INTERIOR: 12,
} as const;

export type MaterialIdValue = (typeof MaterialId)[keyof typeof MaterialId];

export function getOuterMaterialId(kind: PropMaterialKind): MaterialIdValue {
  switch (kind) {
    case 'concrete':
      return MaterialId.CONCRETE;
    case 'wood':
      return MaterialId.WOOD;
    case 'metal':
      return MaterialId.METAL;
  }
}

export function getInteriorMaterialId(matId: number): MaterialIdValue {
  if (matId === MaterialId.ICE || matId === MaterialId.ICE_INTERIOR) {
    return MaterialId.ICE_INTERIOR;
  }
  if (
    matId === MaterialId.CONCRETE ||
    matId === MaterialId.CONCRETE_INTERIOR ||
    matId === MaterialId.PLASTER ||
    matId === MaterialId.COBBLESTONE
  ) {
    return MaterialId.CONCRETE_INTERIOR;
  }
  if (
    matId === MaterialId.WOOD ||
    matId === MaterialId.WOOD_INTERIOR ||
    matId === MaterialId.ROOF_TILE || matId === MaterialId.ROOF_SLATE || matId === MaterialId.ROOF_MOSS
  ) {
    return MaterialId.WOOD_INTERIOR;
  }
  return MaterialId.METAL_INTERIOR;
}

export function getKindFromMaterialId(matId: number): PropMaterialKind {
  if (
    matId === MaterialId.CONCRETE ||
    matId === MaterialId.CONCRETE_INTERIOR ||
    matId === MaterialId.PLASTER ||
    matId === MaterialId.COBBLESTONE ||
    matId === MaterialId.ICE ||
    matId === MaterialId.ICE_INTERIOR
  ) {
    return 'concrete';
  }
  if (
    matId === MaterialId.WOOD ||
    matId === MaterialId.WOOD_INTERIOR ||
    matId === MaterialId.ROOF_TILE || matId === MaterialId.ROOF_SLATE || matId === MaterialId.ROOF_MOSS
  ) {
    return 'wood';
  }
  return 'metal';
}

export function getImpactMaterialId(matId: number): ImpactMaterial {
  if (matId === MaterialId.PLASTER) return 'plaster';
  if (matId === MaterialId.ROOF_TILE || matId === MaterialId.ROOF_MOSS || matId === MaterialId.ROOF_SLATE) return 'tile';
  return getKindFromMaterialId(matId);
}

const fractureInteriors = new Map<PropMaterialKind, THREE.Material>();

export function getFractureInterior(kind: PropMaterialKind): THREE.Material {
  const cached = fractureInteriors.get(kind);
  if (cached) return cached;
  const base = getMaterialLibrary().sliceable[getInteriorMaterialId(getOuterMaterialId(kind))];
  const material = base.clone();
  material.color.setHex(kind === 'wood' ? 0xd9ba90 : kind === 'metal' ? 0xbac3c7 : 0xc8b7a1);
  material.roughness = Math.min(1, material.roughness + 0.11);
  material.bumpScale *= 2.4;
  fractureInteriors.set(kind, material);
  return material;
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function createCanvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  repeat = 1,
  srgb = true
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeInteriorStoneMaps(seed: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const map = createCanvasTexture(256, (ctx, size) => {
    const rng = mulberry32(seed);
    ctx.fillStyle = '#efe5d1';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 650; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 3 + rng() * 14;
      const d = Math.floor(rng() * 30);
      ctx.fillStyle = `rgba(${214 + d}, ${204 + d}, ${188 + d}, 0.16)`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 1500; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const sz = 1 + rng() * 2.4;
      ctx.fillStyle = rng() < 0.35 ? 'rgba(255,252,244,0.58)' : 'rgba(155,138,112,0.24)';
      ctx.fillRect(x, y, sz, sz);
    }
  });
  const bumpMap = createCanvasTexture(
    256,
    (ctx, size) => {
      const rng = mulberry32(seed + 17);
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 1800; i++) {
        const v = Math.floor(82 + rng() * 124);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(rng() * size, rng() * size, 2 + rng() * 2.5, 2 + rng() * 2.5);
      }
    },
    1,
    false
  );
  return { map, bumpMap };
}

function makeInteriorWoodMaps(seed: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const map = createCanvasTexture(256, (ctx, size) => {
    const rng = mulberry32(seed);
    ctx.fillStyle = '#cfa36e';
    ctx.fillRect(0, 0, size, size);
    const cx = size * 0.5;
    const cy = size * 0.5;
    for (let r = 6; r < size * 0.72; r += 4 + rng() * 4.5) {
      ctx.strokeStyle = `rgba(116, 78, 44, ${0.22 + rng() * 0.22})`;
      ctx.lineWidth = 1.2 + rng() * 1.4;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r, r * 0.88, 0.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
  const bumpMap = createCanvasTexture(
    256,
    (ctx, size) => {
      const rng = mulberry32(seed + 23);
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 140; i++) {
        const v = Math.floor(96 + rng() * 68);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(0, rng() * size, size, 1.5);
      }
    },
    1,
    false
  );
  return { map, bumpMap };
}

function makeInteriorMetalMaps(seed: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const map = createCanvasTexture(256, (ctx, size) => {
    const rng = mulberry32(seed);
    ctx.fillStyle = '#d8e4ee';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 380; i++) {
      const x = rng() * size;
      const y = rng() * size;
      ctx.strokeStyle = rng() > 0.42 ? 'rgba(245,250,255,0.34)' : 'rgba(54,68,82,0.2)';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 12 + rng() * 44, y + (rng() - 0.5) * 6);
      ctx.stroke();
    }
  });
  const bumpMap = createCanvasTexture(
    256,
    (ctx, size) => {
      const rng = mulberry32(seed + 41);
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 320; i++) {
        const v = Math.floor(104 + rng() * 52);
        ctx.strokeStyle = `rgb(${v},${v},${v})`;
        ctx.beginPath();
        const x = rng() * size;
        const y = rng() * size;
        ctx.moveTo(x, y);
        ctx.lineTo(x + 28 + rng() * 64, y);
        ctx.stroke();
      }
    },
    1,
    false
  );
  return { map, bumpMap };
}

export interface MaterialLibrary {
  sliceable: THREE.MeshStandardMaterial[];
  roofAlt: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  timberDark: THREE.MeshStandardMaterial;
  goldTrim: THREE.MeshStandardMaterial;
  lanternGlow: THREE.MeshStandardMaterial;
  cobblePaving: THREE.MeshStandardMaterial;
  windowWarm: THREE.MeshStandardMaterial;
  bannerCloth: THREE.MeshStandardMaterial;
}

let cachedLibrary: MaterialLibrary | null = null;

export function getMaterialLibrary(): MaterialLibrary {
  if (cachedLibrary) return cachedLibrary;

  const stoneInt = makeInteriorStoneMaps(102);
  const woodInt = makeInteriorWoodMaps(202);
  const metalInt = makeInteriorMetalMaps(302);

  // Fallback base materials (upgraded immediately in initPbrMaterialLibrary with real Quaternius PNGs!)
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xded3be, roughness: 0.88, metalness: 0.02 });
  const stoneIntMat = new THREE.MeshStandardMaterial({
    map: stoneInt.map,
    bumpMap: stoneInt.bumpMap,
    bumpScale: 0.024,
    roughness: 0.94,
    metalness: 0.02,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x845c40, roughness: 0.78, metalness: 0.02 });
  const woodIntMat = new THREE.MeshStandardMaterial({
    map: woodInt.map,
    bumpMap: woodInt.bumpMap,
    bumpScale: 0.018,
    roughness: 0.84,
    metalness: 0.02,
  });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x768491, roughness: 0.36, metalness: 0.8 });
  const metalIntMat = new THREE.MeshStandardMaterial({
    map: metalInt.map,
    bumpMap: metalInt.bumpMap,
    bumpScale: 0.014,
    roughness: 0.28,
    metalness: 0.88,
  });
  const roofTileMat = new THREE.MeshStandardMaterial({ color: 0xa95e49, roughness: 0.82, metalness: 0.04 });
  const plasterMat = new THREE.MeshStandardMaterial({ color: 0xf2e8d4, roughness: 0.9, metalness: 0.01 });
  const cobbleMat = new THREE.MeshStandardMaterial({ color: 0xc2b7a3, roughness: 0.86, metalness: 0.03 });
  const iceMat = new THREE.MeshStandardMaterial({
    color: 0xaee6fa,
    emissive: 0x164257,
    emissiveIntensity: 0.22,
    roughness: 0.16,
    metalness: 0.08,
    transparent: true,
    opacity: 0.88,
  });
  const iceIntMat = new THREE.MeshStandardMaterial({
    color: 0xcff4ff,
    emissive: 0x225870,
    emissiveIntensity: 0.28,
    roughness: 0.24,
    metalness: 0.06,
    transparent: true,
    opacity: 0.9,
  });

  cachedLibrary = {
    sliceable: [
      stoneMat,
      stoneIntMat,
      woodMat,
      woodIntMat,
      metalMat,
      metalIntMat,
      roofTileMat,
      plasterMat,
      cobbleMat,
      roofTileMat.clone(),
      roofTileMat.clone(),
      iceMat,
      iceIntMat,
    ],
    roofAlt: new THREE.MeshStandardMaterial({ color: 0x4d657d, roughness: 0.8, metalness: 0.06 }),
    trim: new THREE.MeshStandardMaterial({ color: 0xd8cab2, roughness: 0.78, metalness: 0.04 }),
    timberDark: new THREE.MeshStandardMaterial({ color: 0x5c3e2b, roughness: 0.82, metalness: 0.02 }),
    goldTrim: new THREE.MeshStandardMaterial({ color: 0xc6a16d, roughness: 0.35, metalness: 0.72 }),
    lanternGlow: new THREE.MeshStandardMaterial({
      color: 0xffdf99,
      emissive: 0xffb347,
      emissiveIntensity: 0.75,
      roughness: 0.4,
    }),
    cobblePaving: new THREE.MeshStandardMaterial({ color: 0xc7bba6, roughness: 0.88, metalness: 0.03 }),
    windowWarm: new THREE.MeshStandardMaterial({
      color: 0xf7d88a,
      emissive: 0xe6a64c,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    }),
    bannerCloth: new THREE.MeshStandardMaterial({
      color: 0xb9453e,
      roughness: 0.82,
      side: THREE.DoubleSide,
    }),
  };

  return cachedLibrary;
}

/**
 * Upgrade shared building/slicing materials with real Quaternius Medieval Village PBR textures.
 */
export async function initPbrMaterialLibrary(anisotropy: number): Promise<void> {
  const lib = getMaterialLibrary();
  const [
    brickMap,
    brickNorm,
    woodMap,
    woodNorm,
    metalMap,
    roofMap,
    roofNorm,
    plasterMap,
    plasterNorm,
    cobbleMap,
    cobbleNorm,
  ] = await Promise.all([
    loadTexture('./assets/village/T_Brick_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_Brick_Normal.png', false, anisotropy, 1),
    loadTexture('./assets/village/T_WoodTrim_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_WoodTrim_Normal.png', false, anisotropy, 1),
    loadTexture('./assets/village/T_MetalOrnaments_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_RoundTiles_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_RoundTiles_Normal.png', false, anisotropy, 1),
    loadTexture('./assets/village/T_Plaster_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_Plaster_Normal.png', false, anisotropy, 1),
    loadTexture('./assets/village/T_UnevenBrick_BaseColor.png', true, anisotropy, 1),
    loadTexture('./assets/village/T_UnevenBrick_Normal.png', false, anisotropy, 1),
  ]);

  const applyPbr = (
    mat: THREE.MeshStandardMaterial,
    map: THREE.Texture,
    normalMap?: THREE.Texture
  ) => {
    mat.color.setHex(0xffffff);
    mat.map = map;
    if (normalMap) {
      mat.normalMap = normalMap;
      mat.normalScale.set(0.65, 0.65);
    }
    mat.needsUpdate = true;
  };

  applyPbr(lib.sliceable[MaterialId.CONCRETE], brickMap, brickNorm);
  applyPbr(lib.sliceable[MaterialId.WOOD], woodMap, woodNorm);
  applyPbr(lib.sliceable[MaterialId.METAL], metalMap);
  applyPbr(lib.sliceable[MaterialId.ROOF_TILE], roofMap, roofNorm);
  // Share the tile relief. Cool slate and muted moss use the tile luminance so the warm atlas does not muddy them.
  const tileImage = roofMap.image as HTMLImageElement;
  const tileCanvas = document.createElement('canvas');
  tileCanvas.width = tileImage.width;
  tileCanvas.height = tileImage.height;
  const tileContext = tileCanvas.getContext('2d')!;
  tileContext.filter = 'grayscale(1) brightness(1.23)';
  tileContext.drawImage(tileImage, 0, 0);
  const neutralTile = new THREE.CanvasTexture(tileCanvas);
  neutralTile.colorSpace = THREE.SRGBColorSpace;
  neutralTile.wrapS = neutralTile.wrapT = THREE.RepeatWrapping;
  neutralTile.anisotropy = anisotropy;
  for (const [id, color] of [[MaterialId.ROOF_SLATE, 0xa2b6b8], [MaterialId.ROOF_MOSS, 0xb6bb91]] as const) {
    applyPbr(lib.sliceable[id], neutralTile, roofNorm);
    lib.sliceable[id].color.setHex(color);
  }
  applyPbr(lib.sliceable[MaterialId.PLASTER], plasterMap, plasterNorm);
  applyPbr(lib.sliceable[MaterialId.COBBLESTONE], cobbleMap, cobbleNorm);

  applyPbr(lib.trim, brickMap, brickNorm);
  applyPbr(lib.timberDark, woodMap, woodNorm);
  const plazaCobble = cobbleMap.clone();
  plazaCobble.repeat.set(8, 8);
  plazaCobble.needsUpdate = true;
  const plazaNorm = cobbleNorm.clone();
  plazaNorm.repeat.set(8, 8);
  plazaNorm.needsUpdate = true;
  applyPbr(lib.cobblePaving, plazaCobble, plazaNorm);
}

export function createValleyEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x9bcce8);

  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(25, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x86c6eb, side: THREE.BackSide })
  );
  envScene.add(skyDome);

  const sunDisc = new THREE.Mesh(
    new THREE.CircleGeometry(4.5, 16),
    new THREE.MeshBasicMaterial({ color: 0xfff7e2, side: THREE.DoubleSide })
  );
  sunDisc.position.set(16, 20, 12);
  sunDisc.lookAt(0, 0, 0);
  envScene.add(sunDisc);

  const groundBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshBasicMaterial({ color: 0x7ea15b, side: THREE.DoubleSide })
  );
  groundBounce.position.set(0, -10, 0);
  groundBounce.rotation.x = Math.PI / 2;
  envScene.add(groundBounce);

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt.texture;
}
