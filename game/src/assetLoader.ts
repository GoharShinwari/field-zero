import * as THREE from 'three';
import { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CharacterId } from './config';
import { LEGACY_VALLEY } from './districtLayout';
import { retargetMotion } from './characterMotion';

export interface LoadedCharacterAssets {
  model: THREE.Group;
  animations: THREE.AnimationClip[];
}

export const districtModels = {
  flatbed: 'flatbed.glb', sedan: 'sedan.glb', van: 'van.glb', cone: 'cone.glb', crate: 'crate.glb',
  shed: 'shed.glb', stack: 'stack.glb', container: 'container.glb', office: 'office.glb', corner: 'corner.glb',
  skyline: 'skyline.glb', streetlight: 'streetlight.glb', barrier: 'barrier.glb', desk: 'desk.glb',
  chair: 'chair.glb', bench: 'bench.glb', facade: 'city/facade.gltf', vent: 'city/vent.gltf',
  tree: 'green/tree.gltf', shrub: 'green/shrub.gltf',
  hatchback: 'expansion/hatchback.glb', delivery: 'expansion/delivery.glb', loader: 'expansion/loader.glb',
  tire: 'expansion/tire.glb', sofa: 'expansion/sofa.glb', coffeeTable: 'expansion/coffee-table.glb',
  bookcase: 'expansion/bookcase.glb', trashcan: 'expansion/trashcan.glb', houseplant: 'expansion/houseplant.glb',
  fence: 'expansion/fence.glb', planter: 'expansion/planter.glb',
  gableHouse: 'expansion/gable-house.glb', gardenHouse: 'expansion/garden-house.glb',
  cityBrick: 'city/Brick_Plain_3.gltf',
  cityBrickPaired: 'city/Brick_RedWhite_DoubleWindow.gltf',
  cityBrickArched: 'city/Brick_Inset_Window_Curved.gltf',
  cityStone: 'city/Trim_FirstFloor_Wall.gltf',
  cityStoneWindow: 'city/Trim_Window.gltf',
  cityShopWall: 'city/Metal_FirstFloor_Wall_1.gltf',
  cityShopWindow: 'city/Metal_FirstFloor_Window.gltf',
  cityMetalWindow: 'city/Metal_Window.gltf',
  cityClerestory: 'city/Metal_Window_Half.gltf',
  citySheetMetal: 'city/Metal_Plain_1.gltf',
  cityWorkshopWall: 'city/Metal_Plain_3.gltf',
  cityServiceDoor: 'city/Door_1.gltf',
  cityBrickCornice: 'city/Cornice_Brick_Center.gltf',
  cityMetalCornice: 'city/Cornice_Metal_Center.gltf',
  cityStoneCornice: 'city/Cornice_Trim_Center.gltf',
  cityShopDoor: 'city/Door_2.gltf',
  cityLobbyDoor: 'city/Door_3.gltf',
  cityRoof: 'city/Roof_2x2.gltf',
  citySlate: 'city/Roof_Slate_Center.gltf',
  cityBollard: 'city/Prop_Bollard.gltf',
  cityTreePit: 'city/Prop_Planter_Single.gltf',
  citySidewalkPlanter: 'city/Sidewalk_Planter.gltf',
  cityQuayGuard: 'city/Trim_Wall_Guard.gltf',
  cityManhole: 'city/Prop_ManholeCover.gltf',
  cityWalk: 'city/Sidewalk_Straight_3m.gltf',
  cityWalkCorner: 'city/Sidewalk_Corner_Round_3m.gltf',
  terraceRail: 'expansion/terrace-rail.glb',
  cityCrosswalk: 'city/Decal_Crosswalk_Wide.gltf',
  cityFloor: 'city/Floor_4x4.gltf',
} as const;
export type DistrictAsset = keyof typeof districtModels;
export type DistrictAssets = Record<DistrictAsset, THREE.Group>;

export interface AssetBank {
  district?: DistrictAssets;
  characters: Record<CharacterId, LoadedCharacterAssets>;
  trees: Record<string, THREE.Group>;
  bushes: Record<string, THREE.Group>;
  rocks: Record<string, THREE.Group>;
  flowers: Record<string, THREE.Group>;
  grassModels: Record<string, THREE.Group>;
  ruins: Record<string, THREE.Group>;
  furniture: Record<string, THREE.Group>;
  village: Record<string, THREE.Group>;
  props: Record<string, THREE.Group>;
  particles: Record<string, THREE.Texture>;
  shore: Record<string, THREE.Group>;
}

const gltfLoader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();

async function loadGltf(url: string): Promise<GLTF> {
  return new Promise((resolve, reject) => {
    gltfLoader.load(url, resolve, undefined, reject);
  });
}

export async function loadTexture(
  url: string,
  srgb = true,
  anisotropy = 8,
  repeat = 1
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    texLoader.load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeat, repeat);
        tex.anisotropy = anisotropy;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      reject
    );
  });
}

const imageTextures = new Map<string, THREE.Texture>();
const standardTextureSlots = ['map','normalMap','roughnessMap','metalnessMap','aoMap','emissiveMap','alphaMap'] as const;

function shareExternalTextures(material: THREE.MeshStandardMaterial, gltf?: GLTF, url?: string): void {
  for (const slot of standardTextureSlots) {
    const texture = material[slot];
    if (!texture) continue;
    const parser = gltf?.parser;
    const index = parser?.associations.get(texture)?.textures;
    const descriptor = index === undefined ? undefined : parser?.json.textures?.[index];
    const uri = descriptor?.source === undefined ? undefined : parser?.json.images?.[descriptor.source]?.uri;
    const source = typeof uri === 'string' && !uri.startsWith('data:') && url ?
      new URL(uri,new URL(url,document.baseURI)).href : texture.image?.currentSrc || texture.image?.src;
    if (typeof source !== 'string' || !/^https?:/.test(source)) continue;
    const key = [source,texture.colorSpace,texture.channel,texture.wrapS,texture.wrapT,texture.flipY,
      texture.magFilter,texture.minFilter,texture.anisotropy,texture.generateMipmaps,texture.premultiplyAlpha,
      texture.offset.x,texture.offset.y,texture.repeat.x,texture.repeat.y,
      texture.center.x,texture.center.y,texture.rotation].join('|');
    const shared = imageTextures.get(key);
    if (shared) material[slot] = shared;
    else imageTextures.set(key,texture);
  }
}

function normalizeModelMaterials(root: THREE.Object3D, anisotropy: number, gltf?: GLTF, url?: string): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          if (m.map) {
            m.map.anisotropy = anisotropy;
            m.map.colorSpace = THREE.SRGBColorSpace;
            m.map.needsUpdate = true;
          }
          if (m.alphaTest > 0 || (m.transparent && m.alphaMap)) {
            m.side = THREE.DoubleSide;
          }
          shareExternalTextures(m,gltf,url);
          m.needsUpdate = true;
        }
      }
    }
  });
}

async function loadModelGroup(url: string, anisotropy: number): Promise<THREE.Group> {
  const gltf = await loadGltf(url);
  normalizeModelMaterials(gltf.scene, anisotropy, gltf, url);
  return gltf.scene;
}

export function cloneCharacterModel(template: THREE.Group): THREE.Group {
  return cloneSkinned(template) as THREE.Group;
}

async function loadFieldCharacters(aniso: number): Promise<AssetBank['characters']> {
  const base = './assets/field-zero/characters/';
  const [operator, surveyor, motion, supplemental] = await Promise.all([
    loadGltf(base + 'operator.glb'), loadGltf(base + 'surveyor.glb'),
    loadGltf(base + 'motion-1.glb'), loadGltf(base + 'motion-2.glb'),
  ]);
  const make = (asset: GLTF): LoadedCharacterAssets => {
    normalizeModelMaterials(asset.scene, aniso);
    return { model: asset.scene, animations: [...asset.animations,
      ...retargetMotion(motion, asset.scene), ...retargetMotion(supplemental, asset.scene)] };
  };
  return { adventurer: make(operator), mage: make(surveyor) };
}

async function loadDistrictModels(aniso: number): Promise<DistrictAssets> {
  const entries = await Promise.all(Object.entries(districtModels).map(async ([id, path]) => {
    try {
      return [id, await loadModelGroup('./assets/field-zero/district/' + path, aniso)] as const;
    } catch (error) {
      if (!id.startsWith('city')) throw error;
      console.warn(`Breakwater could not load the Market Square model ${path}`, error);
      return [id, new THREE.Group()] as const;
    }
  }));
  return Object.fromEntries(entries) as DistrictAssets;
}

export async function loadAllGameAssets(maxAnisotropy: number): Promise<AssetBank> {
  const aniso = Math.min(16, Math.max(4, maxAnisotropy));

  const charactersJob = loadFieldCharacters(aniso);
  const districtJob = LEGACY_VALLEY ? undefined : loadDistrictModels(aniso);

  // 2. Nature (KayKit Forest Nature + Quaternius Stylized Nature MegaKit)
  const natureKeys: [string, string, 'trees' | 'bushes' | 'rocks' | 'flowers' | 'grassModels'][] = [
    ['tree1', './assets/nature/Tree_1_A_Color1.gltf', 'trees'],
    ['tree2', './assets/nature/Tree_2_A_Color1.gltf', 'trees'],
    ['tree3', './assets/nature/Tree_3_A_Color1.gltf', 'trees'],
    ['tree4', './assets/nature/Tree_4_A_Color1.gltf', 'trees'],
    ['pine1', './assets/nature/Pine_1.gltf', 'trees'],
    ['pine3', './assets/nature/Pine_3.gltf', 'trees'],
    ['bush1', './assets/nature/Bush_1_A_Color1.gltf', 'bushes'],
    ['bush2', './assets/nature/Bush_2_A_Color1.gltf', 'bushes'],
    ['bush3', './assets/nature/Bush_3_A_Color1.gltf', 'bushes'],
    ['rock1a', './assets/nature/Rock_1_A_Color1.gltf', 'rocks'],
    ['rock1e', './assets/nature/Rock_1_E_Color1.gltf', 'rocks'],
    ['rock2a', './assets/nature/Rock_2_A_Color1.gltf', 'rocks'],
    ['rock3a', './assets/nature/Rock_3_A_Color1.gltf', 'rocks'],
    ['flower3', './assets/nature/Flower_3_Group.gltf', 'flowers'],
    ['flower4', './assets/nature/Flower_4_Group.gltf', 'flowers'],
    ['fern', './assets/nature/Fern_1.gltf', 'flowers'],
    ['mushroom', './assets/nature/Mushroom_Common.gltf', 'flowers'],
    ['grass1', './assets/nature/Grass_1_A_Color1.gltf', 'grassModels'],
  ];

  // 3. Ruins (KayKit Dungeon)
  const ruinKeys: [string, string][] = [
    ['pillar', './assets/ruins/pillar.gltf'],
    ['pillar_decorated', './assets/ruins/pillar_decorated.gltf'],
    ['wall_arched', './assets/ruins/wall_arched.gltf'],
    ['wall_broken', './assets/ruins/wall_broken.gltf'],
    ['wall_cracked', './assets/ruins/wall_cracked.gltf'],
    ['crates_stacked', './assets/ruins/crates_stacked.gltf'],
    ['barrel_large', './assets/ruins/barrel_large_decorated.gltf'],
    ['banner', './assets/ruins/banner_patternB_green.gltf'],
  ];

  // 4. Furniture (KayKit Furniture Bits)
  const furnitureKeys: [string, string][] = [
    ['table', './assets/furniture/table_medium_long.gltf'],
    ['chair', './assets/furniture/chair_A_wood.gltf'],
    ['stool', './assets/furniture/chair_stool_wood.gltf'],
    ['bed', './assets/furniture/bed_single_A.gltf'],
    ['cabinet', './assets/furniture/cabinet_small.gltf'],
    ['rug', './assets/furniture/rug_rectangle_A.gltf'],
    ['lamp', './assets/furniture/lamp_standing.gltf'],
  ];

  // 5. Village architectural trim & doors/windows (Quaternius Medieval Village)
  const villageKeys: [string, string][] = [
    ['doorframe', './assets/village/DoorFrame_Round_WoodDark.gltf'],
    ['door', './assets/village/Door_1_Round.gltf'],
    ['window', './assets/village/Window_Wide_Round1.gltf'],
    ['shutters', './assets/village/WindowShutters_Wide_Round_Open.gltf'],
    ['balcony', './assets/village/Balcony_Simple_Straight.gltf'],
    ['dormer', './assets/village/Roof_Dormer_RoundTile.gltf'],
  ];

  // 6. Fantasy Props + KayKit Resource Bits
  const propKeys: [string, string][] = [
    ['anvil', './assets/props/Anvil.gltf'],
    ['barrel', './assets/props/Barrel_Apples.gltf'],
    ['bench', './assets/props/Bench.gltf'],
    ['crate', './assets/props/Crate_Wooden.gltf'],
    ['crate_metal', './assets/props/Crate_Metal.gltf'],
    ['iron_bars', './assets/props/Iron_Bars_Stack_Large.gltf'],
    ['wood_planks', './assets/props/Wood_Planks_Stack_Large.gltf'],
    ['wood_logs', './assets/props/Wood_Log_Stack.gltf'],
    ['stone_bricks', './assets/props/Stone_Bricks_Stack_Large.gltf'],
    ['cart', './assets/props/Stall_Cart_Empty.gltf'],
  ];

  // 7. Kenney Particles
  const particleKeys: [string, string][] = [
    ['slash', './assets/field-zero/fx/slash.png'],
    ['smoke', './assets/particles/smoke_01.png'],
  ];

  const trees: Record<string, THREE.Group> = {};
  const bushes: Record<string, THREE.Group> = {};
  const rocks: Record<string, THREE.Group> = {};
  const flowers: Record<string, THREE.Group> = {};
  const grassModels: Record<string, THREE.Group> = {};
  const ruins: Record<string, THREE.Group> = {};
  const furniture: Record<string, THREE.Group> = {};
  const village: Record<string, THREE.Group> = {};
  const props: Record<string, THREE.Group> = {};
  const particles: Record<string, THREE.Texture> = {};

  const shore: AssetBank['shore'] = {};
  const shoreline = {
    rock1: 'shore/Rock_Medium_1.gltf', rock2: 'shore/Rock_Medium_2.gltf',
    pathWide: 'shore/RockPath_Round_Wide.gltf', pathSmall: 'shore/RockPath_Round_Small_1.gltf',
    lily: 'wetland/waterlily_A.gltf', rush: 'wetland/waterplant_A.gltf',
  };
  const jobs: Promise<void>[] = Object.entries(LEGACY_VALLEY ? shoreline : {}).map(async ([key,path]) => {
    shore[key] = await loadModelGroup('./assets/'+path,aniso);
  });

  for (const [key, url, bucket] of LEGACY_VALLEY ? natureKeys : []) {
    jobs.push(
      loadModelGroup(url, aniso).then((g) => {
        const target =
          bucket === 'trees'
            ? trees
            : bucket === 'bushes'
              ? bushes
              : bucket === 'rocks'
                ? rocks
                : bucket === 'flowers'
                  ? flowers
                  : grassModels;
        target[key] = g;
      })
    );
  }
  for (const [key, url] of LEGACY_VALLEY ? ruinKeys : []) {
    jobs.push(
      loadModelGroup(url, aniso).then((g) => {
        ruins[key] = g;
      })
    );
  }
  for (const [key, url] of furnitureKeys) {
    jobs.push(
      loadModelGroup(url, aniso).then((g) => {
        furniture[key] = g;
      })
    );
  }
  for (const [key, url] of LEGACY_VALLEY ? villageKeys : []) {
    jobs.push(
      loadModelGroup(url, aniso).then((g) => {
        village[key] = g;
      })
    );
  }
  for (const [key, url] of propKeys) {
    jobs.push(
      loadModelGroup(url, aniso)
        .then((g) => {
          props[key] = g;
        })
        .catch(() => {
          // Optional props can be absent without blocking map startup.
        })
    );
  }
  for (const [key, url] of particleKeys) {
    jobs.push(
      loadTexture(url, true, aniso, 1).then((t) => {
        particles[key] = t;
      })
    );
  }

  const [characters, district] = await Promise.all([charactersJob, districtJob, Promise.all(jobs)]);

  if (village.window && village.shutters) {
    // Center the matching trim pieces around their shared wall placement point.
    const trimBounds = new THREE.Box3().setFromObject(village.window).expandByObject(village.shutters);
    const centerY = (trimBounds.min.y + trimBounds.max.y) / 2;
    for (const key of ['window', 'shutters']) {
      const trim = village[key];
      trim.position.y -= centerY;
      const mount = new THREE.Group();
      mount.add(trim);
      village[key] = mount;
    }
  }

  return {
    characters,
    district,
    trees,
    bushes,
    rocks,
    flowers,
    grassModels,
    ruins,
    furniture,
    village,
    props,
    particles,
    shore,
  };
}
