import { controlDefaults, parseControlBindings } from './controlBindings';
import { DISTRICT_LOOK_AT, DISTRICT_SPAWN, LEGACY_VALLEY } from './districtLayout';
import { DEFAULT_WORLD, parseWorldPreferences, WorldPreferences } from './environment';
import { LimitlessSettings, parseLimitlessSettings } from './limitlessSettings';
import { REGIONS, VALLEY, WORLD_BOUNDS } from './worldLayout';
export type PropMaterialKind = 'concrete' | 'wood' | 'metal';
export type ImpactMaterial = PropMaterialKind | 'plaster' | 'tile' | 'glass';
export type QualityPreset = 'low' | 'medium' | 'high';
export type ViewMode = 'third' | 'first';
export type ActiveAbility = 'dismantle' | 'flight' | 'super-speed' | 'teleport' | 'swap' | 'intangibility' | 'telekinesis' | 'fire' | 'air' | 'earth' | 'water' | 'portals' | 'size' | 'lightning' | 'explosion' | 'time' | 'matter' | 'limitless' | 'clones';
export type CharacterId = 'adventurer' | 'mage';
export type SuperSpeedVfxStyle = 'pure' | 'afterimages' | 'lightning' | 'minimal';
export type TeleportMomentumMode = 'stabilize' | 'preserve';
export type TeleportPreviewDetail = 'full' | 'minimal';
export type SwapMomentumMode = 'own' | 'exchange' | 'stabilize';
export type SwapSlotAlignment = 'supported' | 'strict';
export type SwapAssistMode = 'standard' | 'narrow' | 'off';
export const CHARACTERS = {
  adventurer: {
    name: 'Operator',
    description: 'Hooded streetwear and a low-profile silhouette.',
    sleeve: 0x35424b, cuff: 0x444750, glove: 0x634837, skin: 0xd7a27d,
  },
  mage: {
    name: 'Surveyor',
    description: 'Civilian workwear for field testing.',
    sleeve: 0x314758, cuff: 0x48515a, glove: 0x2a4569, skin: 0xe6c3a8,
  },
} satisfies Record<CharacterId, { name: string; description: string; sleeve: number; cuff: number; glove: number; skin: number }>;

export interface QualitySettings {
  pixelRatioCap: number;
  renderScale: number;
  grassDensity: number;
  shadowMapSize: number;
  shadowDistance: number;
  postLevel: 'minimal' | 'restrained' | 'full';
  msaaSamples: number;
  dustDensity: number;
}

export const QUALITY_PRESETS: Record<QualityPreset, QualitySettings> = {
  low: {
    pixelRatioCap: 1.0,
    renderScale: 0.85,
    grassDensity: 0.38,
    shadowMapSize: 1024,
    shadowDistance: 28,
    postLevel: 'minimal',
    msaaSamples: 0,
    dustDensity: 0.55,
  },
  medium: {
    pixelRatioCap: 1.5,
    renderScale: 1.0,
    grassDensity: 0.7,
    shadowMapSize: 2048,
    shadowDistance: 48,
    postLevel: 'restrained',
    msaaSamples: 2,
    dustDensity: 0.8,
  },
  high: {
    pixelRatioCap: 2.0,
    renderScale: 1.0,
    grassDensity: 1.0,
    shadowMapSize: 2048,
    shadowDistance: 70,
    postLevel: 'full',
    msaaSamples: 4,
    dustDensity: 1.0,
  },
};

export interface SuperSpeedSettings {
  maxSprintSpeed: number;
  perceptionScale: number;
  perceptionWalkSpeed: number;
  perceptionDurationSec: number;
  wallRunEnabled: boolean;
  waterRunEnabled: boolean;
  impactDestruction: boolean;
  vfxStyle: SuperSpeedVfxStyle;
  effectIntensity: number;
  extendedReach: boolean;
}

export const DEFAULT_SUPER_SPEED_SETTINGS: SuperSpeedSettings = {
  maxSprintSpeed: 60,
  perceptionScale: 0.03,
  perceptionWalkSpeed: 6,
  perceptionDurationSec: 0,
  wallRunEnabled: true,
  waterRunEnabled: true,
  impactDestruction: true,
  vfxStyle: 'pure',
  effectIntensity: 1.0,
  extendedReach: false,
};

export interface TeleportSettings {
  range: number;
  cooldownSec: number;
  momentumMode: TeleportMomentumMode;
  airBlinkEnabled: boolean;
  defaultAirDistance: number;
  ledgeAssistEnabled: boolean;
  carryTeleportEnabled: boolean;
  passengerMaxMass: number;
  passengerMaxDimension: number;
  previewDetail: TeleportPreviewDetail;
  effectIntensity: number;
  reducedFlashes: boolean;
}

export const DEFAULT_TELEPORT_SETTINGS: TeleportSettings = {
  range: 80,
  cooldownSec: 0.3,
  momentumMode: 'stabilize',
  airBlinkEnabled: true,
  defaultAirDistance: 20,
  ledgeAssistEnabled: true,
  carryTeleportEnabled: true,
  passengerMaxMass: 3000,
  passengerMaxDimension: 12,
  previewDetail: 'full',
  effectIntensity: 1.0,
  reducedFlashes: false,
};

export interface SwapSettings {
  range: number;
  pairSpan: number;
  cooldownSec: number;
  momentumMode: SwapMomentumMode;
  slotAlignment: SwapSlotAlignment;
  targetAssist: SwapAssistMode;
  maxMass: number;
  maxDimension: number;
  effectIntensity: number;
  reducedFlashes: boolean;
}

export const DEFAULT_SWAP_SETTINGS: SwapSettings = {
  range: 80,
  pairSpan: 120,
  cooldownSec: 0.2,
  momentumMode: 'own',
  slotAlignment: 'supported',
  targetAssist: 'standard',
  maxMass: 3000,
  maxDimension: 12,
  effectIntensity: 0.75,
  reducedFlashes: false,
};

export type PhasePolicy = 'unrestricted' | 'safe' | 'eject';

export interface PhaseSettings {
  policy: PhasePolicy;
  carry: boolean;
  vision: boolean;
  reducedMotion: boolean;
  speed: number;
  sprint: number;
  depth: number;
  radius: number;
  effects: number;
  audio: number;
}

export const DEFAULT_PHASE_SETTINGS: PhaseSettings = {
  policy: 'unrestricted', carry: true, vision: true, reducedMotion: false,
  speed: 9, sprint: 18, depth: 35, radius: 4, effects: 0.85, audio: 0.75,
};

export interface TelekinesisSettings {
  acquisitionRange: number;
  maxGripDistance: number;
  maxTargets: number;
  maxTotalMass: number;
  throwSpeed: number;
  forceStrength: number;
  fieldRadius: number;
  maintainLos: boolean;
  effectIntensity: number;
}

export const DEFAULT_TELEKINESIS_SETTINGS: TelekinesisSettings = {
  acquisitionRange: 65,
  maxGripDistance: 35,
  maxTargets: 8,
  maxTotalMass: 1000,
  throwSpeed: 45,
  forceStrength: 1.0,
  fieldRadius: 7.5,
  maintainLos: true,
  effectIntensity: 0.85,
};

export interface FireSettings {
  heatOutput: number;
  spreadEnabled: boolean;
  spreadRadius: number;
  waveRange: number;
  blueFlame: boolean;
  effectIntensity: number;
}

export const DEFAULT_FIRE_SETTINGS: FireSettings = {
  heatOutput: 1.0,
  spreadEnabled: true,
  spreadRadius: 15,
  waveRange: 30,
  blueFlame: false,
  effectIntensity: 0.9,
};

export interface AirSettings {
  gustStrength: number;
  vortexRadius: number;
  vortexDuration: number;
  hopImpulse: number;
  groundedHopOnly: boolean;
  effectIntensity: number;
}

export const DEFAULT_AIR_SETTINGS: AirSettings = {
  gustStrength: 1.0,
  vortexRadius: 5.0,
  vortexDuration: 4.0,
  hopImpulse: 9.5,
  groundedHopOnly: false,
  effectIntensity: 0.88,
};

export interface EarthSettings {
  sourceRange: number;
  editRadius: number;
  editHeight: number;
  constructionWidth: number;
  constructionThickness: number;
  constructionSegment: number;
  constructionRate: number;
  constructionSmoothing: number;
  constructionSpan: number;
  terrainEditEnabled: boolean;
  structureProtection: boolean;
  sandboxCreate: boolean;
  effectIntensity: number;
}

export const DEFAULT_EARTH_SETTINGS: EarthSettings = {
  sourceRange: 30,
  editRadius: 3.5,
  editHeight: 3.0,
  constructionWidth: 2.4,
  constructionThickness: .36,
  constructionSegment: 1.6,
  constructionRate: 4,
  constructionSmoothing: .2,
  constructionSpan: 8.6,
  terrainEditEnabled: true,
  structureProtection: true,
  sandboxCreate: false,
  effectIntensity: 0.9,
};

export interface WaterSettings {
  requireSource: boolean;
  maxReserve: number;
  forceStrength: number;
  localFlowEnabled: boolean;
  effectIntensity: number;
}

export const DEFAULT_WATER_SETTINGS: WaterSettings = {
  requireSource: true,
  maxReserve: 3.0,
  forceStrength: 1.0,
  localFlowEnabled: true,
  effectIntensity: 0.9,
};

export type PortalMomentumMode = 'fling' | 'stabilize';
export type PortalResolutionMode = 'auto' | '512' | '768' | '1024';

export interface PortalsSettings {
  range: number;
  apertureWidth: number;
  apertureHeight: number;
  freeDistance: number;
  momentumMode: PortalMomentumMode;
  reducedRoll: boolean;
  surfacePlacementEnabled: boolean;
  portalResolution: PortalResolutionMode;
  recursionDepth: number;
  effectIntensity: number;
}

export const DEFAULT_PORTALS_SETTINGS: PortalsSettings = {
  range: 80,
  apertureWidth: 1.25,
  apertureHeight: 1.8,
  freeDistance: 8,
  momentumMode: 'fling',
  reducedRoll: true,
  surfacePlacementEnabled: true,
  portalResolution: 'auto',
  recursionDepth: 1,
  effectIntensity: 0.9,
};

export type SizeMassPolicy = 'density' | 'fixed';
export type SizeMomentumPolicy = 'preserve' | 'momentum';

export interface SizeSettings {
  minPlayerScale: number;
  maxPlayerScale: number;
  minObjectScale: number;
  maxObjectScale: number;
  range: number;
  scaleRate: number;
  massPolicy: SizeMassPolicy;
  momentumPolicy: SizeMomentumPolicy;
  carryScalePolicy: 'scaled' | 'fixed';
  growthPush: boolean;
  effectIntensity: number;
}

export const DEFAULT_SIZE_SETTINGS: SizeSettings = {
  minPlayerScale: 0.25,
  maxPlayerScale: 4.0,
  minObjectScale: 0.2,
  maxObjectScale: 4.0,
  range: 40,
  scaleRate: 1.42,
  massPolicy: 'density',
  momentumPolicy: 'preserve',
  carryScalePolicy: 'scaled',
  growthPush: false,
  effectIntensity: 0.88,
};

export interface LightningSettings {
  range: number;
  chainCount: number;
  conductivityWeight: number;
  chargeStrength: number;
  strikeRadius: number;
  debounceSec: number;
  reducedFlashes: boolean;
  effectIntensity: number;
}

export const DEFAULT_LIGHTNING_SETTINGS: LightningSettings = {
  range: 45,
  chainCount: 5,
  conductivityWeight: 1.0,
  chargeStrength: 1.0,
  strikeRadius: 3.5,
  debounceSec: 0.2,
  reducedFlashes: false,
  effectIntensity: 0.9,
};

export interface ExplosionSettings {
  range: number;
  blastRadius: number;
  blastStrength: number;
  structureDamage: boolean;
  terrainCrater: boolean;
  occlusion: boolean;
  timedDelaySec: number;
  selfRecoil: boolean;
  reducedFlashes: boolean;
  effectIntensity: number;
}

export const DEFAULT_EXPLOSION_SETTINGS: ExplosionSettings = {
  range: 60,
  blastRadius: 6.5,
  blastStrength: 1.0,
  structureDamage: true,
  terrainCrater: true,
  occlusion: true,
  timedDelaySec: 0,
  selfRecoil: false,
  reducedFlashes: false,
  effectIntensity: 0.9,
};

export interface TimeSettings {
  cooldown: number;
  historySeconds: number;
  historyMemoryMb: number;
  freezeLimit: number;
  rewindEffects: boolean;
}

export const DEFAULT_TIME_SETTINGS: TimeSettings = {
  cooldown: 40, historySeconds: 10, historyMemoryMb: 64, freezeLimit: 12, rewindEffects: true,
};

export interface MatterSettings {
  radius: number;
  range: number;
  intensity: number;
  waveSpeed: number;
  height: number;
  fieldInterval: number;
  repairsPerTick: number;
  repairMaterials: boolean;
  requireFragments: boolean;
  useOriginalPose: boolean;
}

export const DEFAULT_MATTER_SETTINGS: MatterSettings = {
  radius: 5, range: 45, intensity: 55, waveSpeed: 16, height: 3, fieldInterval: 0.55, repairsPerTick: 1, repairMaterials: true, requireFragments: false, useOriginalPose: false,
};

export interface EnvironmentGraphics {
  shadows: QualityPreset | 'auto';
  water: QualityPreset | 'auto';
  vegetation: QualityPreset | 'auto';
  distance: QualityPreset | 'auto';
}

export const DEFAULT_ENVIRONMENT_GRAPHICS: EnvironmentGraphics = {
  shadows: 'auto', water: 'auto', vegetation: 'auto', distance: 'auto',
};

function parseEnvironmentGraphics(raw: Partial<EnvironmentGraphics> | undefined): EnvironmentGraphics {
  const choice = (value: unknown) => value === 'low' || value === 'medium' || value === 'high' ? value : 'auto';
  return { shadows: choice(raw?.shadows), water: choice(raw?.water), vegetation: choice(raw?.vegetation), distance: choice(raw?.distance) };
}

export interface UserSettings {
  bindings: import('./controlBindings').ControlBindings;
  environmentGraphics: EnvironmentGraphics;
  world: WorldPreferences;
  hudMode: 'minimal' | 'standard' | 'detailed' | 'hidden' | 'developer';
  hints: boolean;
  resourceNumbers: boolean;
  reducedMotion: boolean;
  uiScale: number;
  highContrast: boolean;
  reducedFlashes: boolean;
  ambience: number;
  effectsVolume: number;
  character: CharacterId;
  ability: ActiveAbility;
  sensitivity: number;
  fov: number;
  cameraDistance: number;
  cameraMotion: number;
  bloomIntensity: number;
  renderScale: number;
  quality: QualityPreset;
  muted: boolean;
  volume: number;
  reducedEffects: boolean;
  preferredView: ViewMode;
  flightDestruction: number;
  superSpeed: SuperSpeedSettings;
  teleport: TeleportSettings;
  swap: SwapSettings;
  phase: PhaseSettings;
  telekinesis: TelekinesisSettings;
  fire: FireSettings;
  air: AirSettings;
  earth: EarthSettings;
  water: WaterSettings;
  portals: PortalsSettings;
  size: SizeSettings;
  lightning: LightningSettings;
  explosion: ExplosionSettings;
  time: TimeSettings;
  matter: MatterSettings;
  limitless: LimitlessSettings;
  clones: import('./shadowClones').ShadowCloneSettings;
}

export const DEFAULT_SETTINGS: UserSettings = {
  bindings: { ...controlDefaults },
  environmentGraphics: { ...DEFAULT_ENVIRONMENT_GRAPHICS },
  world: { ...DEFAULT_WORLD },
  hudMode: 'standard',
  hints: true,
  resourceNumbers: false,
  reducedMotion: false,
  uiScale: 100,
  highContrast: false,
  reducedFlashes: false,
  ambience: .8,
  effectsVolume: 1,
  character: 'adventurer',
  ability: 'dismantle',
  sensitivity: 0.002,
  fov: 68,
  cameraDistance: 3.5,
  cameraMotion: 1,
  bloomIntensity: 1,
  renderScale: 1.0,
  quality: 'medium',
  muted: false,
  volume: 0.32,
  reducedEffects: false,
  preferredView: 'third',
  flightDestruction: 1.2,
  superSpeed: { ...DEFAULT_SUPER_SPEED_SETTINGS },
  teleport: { ...DEFAULT_TELEPORT_SETTINGS },
  swap: { ...DEFAULT_SWAP_SETTINGS },
  phase: { ...DEFAULT_PHASE_SETTINGS },
  telekinesis: { ...DEFAULT_TELEKINESIS_SETTINGS },
  fire: { ...DEFAULT_FIRE_SETTINGS },
  air: { ...DEFAULT_AIR_SETTINGS },
  earth: { ...DEFAULT_EARTH_SETTINGS },
  water: { ...DEFAULT_WATER_SETTINGS },
  portals: { ...DEFAULT_PORTALS_SETTINGS },
  size: { ...DEFAULT_SIZE_SETTINGS },
  lightning: { ...DEFAULT_LIGHTNING_SETTINGS },
  explosion: { ...DEFAULT_EXPLOSION_SETTINGS },
  time: { ...DEFAULT_TIME_SETTINGS },
  matter: { ...DEFAULT_MATTER_SETTINGS },
  limitless: parseLimitlessSettings(),
  clones: { maxClones: 6, defaultSummonCount: 1, cloneDurability: 1, autonomyEnabled: true, friendlyFire: false, defaultReleaseBehavior: 'idle', emergencySuccession: true, wakeOnDisturbance: true, showBodyMarkers: true, transitionEffects: true, recallInstant: false },
};

const SETTINGS_STORAGE_KEY = 'jjk_sandbox_v04_settings';

function clampNum(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function parseSuperSpeedSettings(raw: Partial<SuperSpeedSettings> | undefined): SuperSpeedSettings {
  const s = raw ?? {};
  const style = s.vfxStyle;
  const vfxStyle: SuperSpeedVfxStyle =
    style === 'afterimages' || style === 'lightning' || style === 'minimal' || style === 'pure'
      ? style
      : DEFAULT_SUPER_SPEED_SETTINGS.vfxStyle;
  return {
    maxSprintSpeed: clampNum(s.maxSprintSpeed, DEFAULT_SUPER_SPEED_SETTINGS.maxSprintSpeed, 15, 120),
    perceptionScale: clampNum(s.perceptionScale, DEFAULT_SUPER_SPEED_SETTINGS.perceptionScale, 0.01, 0.5),
    perceptionWalkSpeed: clampNum(s.perceptionWalkSpeed, DEFAULT_SUPER_SPEED_SETTINGS.perceptionWalkSpeed, 3, 15),
    perceptionDurationSec: clampNum(s.perceptionDurationSec, DEFAULT_SUPER_SPEED_SETTINGS.perceptionDurationSec, 0, 30),
    wallRunEnabled: typeof s.wallRunEnabled === 'boolean' ? s.wallRunEnabled : DEFAULT_SUPER_SPEED_SETTINGS.wallRunEnabled,
    waterRunEnabled: typeof s.waterRunEnabled === 'boolean' ? s.waterRunEnabled : DEFAULT_SUPER_SPEED_SETTINGS.waterRunEnabled,
    impactDestruction: typeof s.impactDestruction === 'boolean' ? s.impactDestruction : DEFAULT_SUPER_SPEED_SETTINGS.impactDestruction,
    vfxStyle,
    effectIntensity: clampNum(s.effectIntensity, DEFAULT_SUPER_SPEED_SETTINGS.effectIntensity, 0.2, 1.0),
    extendedReach: typeof s.extendedReach === 'boolean' ? s.extendedReach : DEFAULT_SUPER_SPEED_SETTINGS.extendedReach,
  };
}

function parseTeleportSettings(raw: Partial<TeleportSettings> | undefined): TeleportSettings {
  const t = raw ?? {};
  const momentumMode: TeleportMomentumMode =
    t.momentumMode === 'preserve' ? 'preserve' : 'stabilize';
  const previewDetail: TeleportPreviewDetail =
    t.previewDetail === 'minimal' ? 'minimal' : 'full';
  const range = clampNum(t.range, DEFAULT_TELEPORT_SETTINGS.range, 10, 200);
  return {
    range,
    cooldownSec: clampNum(t.cooldownSec, DEFAULT_TELEPORT_SETTINGS.cooldownSec, 0, 3.0),
    momentumMode,
    airBlinkEnabled:
      typeof t.airBlinkEnabled === 'boolean'
        ? t.airBlinkEnabled
        : DEFAULT_TELEPORT_SETTINGS.airBlinkEnabled,
    defaultAirDistance: clampNum(
      t.defaultAirDistance,
      DEFAULT_TELEPORT_SETTINGS.defaultAirDistance,
      4,
      Math.min(60, range)
    ),
    ledgeAssistEnabled:
      typeof t.ledgeAssistEnabled === 'boolean'
        ? t.ledgeAssistEnabled
        : DEFAULT_TELEPORT_SETTINGS.ledgeAssistEnabled,
    carryTeleportEnabled:
      typeof t.carryTeleportEnabled === 'boolean'
        ? t.carryTeleportEnabled
        : DEFAULT_TELEPORT_SETTINGS.carryTeleportEnabled,
    passengerMaxMass: clampNum(t.passengerMaxMass, DEFAULT_TELEPORT_SETTINGS.passengerMaxMass, 50, 10000),
    passengerMaxDimension: clampNum(t.passengerMaxDimension, DEFAULT_TELEPORT_SETTINGS.passengerMaxDimension, 2, 24),
    previewDetail,
    effectIntensity: clampNum(t.effectIntensity, DEFAULT_TELEPORT_SETTINGS.effectIntensity, 0.2, 1.0),
    reducedFlashes:
      typeof t.reducedFlashes === 'boolean'
        ? t.reducedFlashes
        : DEFAULT_TELEPORT_SETTINGS.reducedFlashes,
  };
}

function parseSwapSettings(raw: Partial<SwapSettings> | undefined, legacyLimits: boolean): SwapSettings {
  const s = raw ?? {};
  const momentumMode: SwapMomentumMode =
    s.momentumMode === 'exchange' || s.momentumMode === 'stabilize' ? s.momentumMode : 'own';
  const slotAlignment: SwapSlotAlignment =
    s.slotAlignment === 'strict' ? 'strict' : 'supported';
  const targetAssist: SwapAssistMode =
    s.targetAssist === 'off' || s.targetAssist === 'narrow' ? s.targetAssist : 'standard';
  const range = clampNum(s.range, DEFAULT_SWAP_SETTINGS.range, 10, 200);
  const pairSpan = clampNum(s.pairSpan, DEFAULT_SWAP_SETTINGS.pairSpan, range, 300);
  return {
    range,
    pairSpan,
    cooldownSec: clampNum(s.cooldownSec, DEFAULT_SWAP_SETTINGS.cooldownSec, 0, 3.0),
    momentumMode,
    slotAlignment,
    targetAssist,
    maxMass: clampNum(legacyLimits && s.maxMass === 1000 ? undefined : s.maxMass, DEFAULT_SWAP_SETTINGS.maxMass, 5, 10000),
    maxDimension: clampNum(legacyLimits && s.maxDimension === 4 ? undefined : s.maxDimension, DEFAULT_SWAP_SETTINGS.maxDimension, 1, 24),
    effectIntensity: clampNum(s.effectIntensity, DEFAULT_SWAP_SETTINGS.effectIntensity, 0, 1.0),
    reducedFlashes:
      typeof s.reducedFlashes === 'boolean'
        ? s.reducedFlashes
        : DEFAULT_SWAP_SETTINGS.reducedFlashes,
  };
}

function parsePhaseSettings(raw: Partial<PhaseSettings> | undefined): PhaseSettings {
  const value = raw ?? {};
  const defaults = DEFAULT_PHASE_SETTINGS;
  const speed = clampNum(value.speed, defaults.speed, 3, 25);
  return {
    policy: value.policy === 'safe' || value.policy === 'eject' ? value.policy : defaults.policy,
    carry: typeof value.carry === 'boolean' ? value.carry : defaults.carry,
    vision: typeof value.vision === 'boolean' ? value.vision : defaults.vision,
    reducedMotion: value.reducedMotion === true,
    speed,
    sprint: Math.max(speed, clampNum(value.sprint, defaults.sprint, 5, 40)),
    depth: clampNum(value.depth, defaults.depth, 10, 60),
    radius: clampNum(value.radius, defaults.radius, 1, 8),
    effects: clampNum(value.effects, defaults.effects, 0, 1),
    audio: clampNum(value.audio, defaults.audio, 0, 1),
  };
}

function parseTelekinesisSettings(raw: Partial<TelekinesisSettings> | undefined): TelekinesisSettings {
  const t = raw ?? {};
  const d = DEFAULT_TELEKINESIS_SETTINGS;
  return {
    acquisitionRange: clampNum(t.acquisitionRange, d.acquisitionRange, 20, 120),
    maxGripDistance: clampNum(t.maxGripDistance, d.maxGripDistance, 10, 60),
    maxTargets: Math.round(clampNum(t.maxTargets, d.maxTargets, 1, 12)),
    maxTotalMass: clampNum(t.maxTotalMass, d.maxTotalMass, 50, 2500),
    throwSpeed: clampNum(t.throwSpeed, d.throwSpeed, 15, 70),
    forceStrength: clampNum(t.forceStrength, d.forceStrength, 0.4, 1.8),
    fieldRadius: clampNum(t.fieldRadius, d.fieldRadius, 3, 16),
    maintainLos: typeof t.maintainLos === 'boolean' ? t.maintainLos : d.maintainLos,
    effectIntensity: clampNum(t.effectIntensity, d.effectIntensity, 0, 1),
  };
}

function parseFireSettings(raw: Partial<FireSettings> | undefined): FireSettings {
  const f = raw ?? {};
  const d = DEFAULT_FIRE_SETTINGS;
  return {
    heatOutput: clampNum(f.heatOutput, d.heatOutput, 0.4, 1.8),
    spreadEnabled: typeof f.spreadEnabled === 'boolean' ? f.spreadEnabled : d.spreadEnabled,
    spreadRadius: clampNum(f.spreadRadius, d.spreadRadius, 4, 24),
    waveRange: clampNum(f.waveRange, d.waveRange, 16, 40),
    blueFlame: typeof f.blueFlame === 'boolean' ? f.blueFlame : d.blueFlame,
    effectIntensity: clampNum(f.effectIntensity, d.effectIntensity, 0, 1),
  };
}

function parseAirSettings(raw: Partial<AirSettings> | undefined): AirSettings {
  const a = raw ?? {};
  const d = DEFAULT_AIR_SETTINGS;
  return {
    gustStrength: clampNum(a.gustStrength, d.gustStrength, 0.4, 1.8),
    vortexRadius: clampNum(a.vortexRadius, d.vortexRadius, 2, 10),
    vortexDuration: clampNum(a.vortexDuration, d.vortexDuration, 2, 8),
    hopImpulse: clampNum(a.hopImpulse, d.hopImpulse, 5, 16),
    groundedHopOnly: typeof a.groundedHopOnly === 'boolean' ? a.groundedHopOnly : d.groundedHopOnly,
    effectIntensity: clampNum(a.effectIntensity, d.effectIntensity, 0, 1),
  };
}

function parseEarthSettings(raw: Partial<EarthSettings> | undefined): EarthSettings {
  const e = raw ?? {};
  const d = DEFAULT_EARTH_SETTINGS;
  return {
    sourceRange: clampNum(e.sourceRange, d.sourceRange, 12, 50),
    editRadius: clampNum(e.editRadius, d.editRadius, 1.5, 8.0),
    editHeight: clampNum(e.editHeight, d.editHeight, 1.0, 5.0),
    constructionWidth: clampNum(e.constructionWidth, d.constructionWidth, 1.2, 4.0),
    constructionThickness: clampNum(e.constructionThickness, d.constructionThickness, .24, .8),
    constructionSegment: clampNum(e.constructionSegment, d.constructionSegment, 1.2, 2.4),
    constructionRate: clampNum(e.constructionRate, d.constructionRate, 2, 6),
    constructionSmoothing: clampNum(e.constructionSmoothing, d.constructionSmoothing, 0, .7),
    constructionSpan: clampNum(e.constructionSpan, d.constructionSpan, 3, 12),
    terrainEditEnabled: typeof e.terrainEditEnabled === 'boolean' ? e.terrainEditEnabled : d.terrainEditEnabled,
    structureProtection: typeof e.structureProtection === 'boolean' ? e.structureProtection : d.structureProtection,
    sandboxCreate: typeof e.sandboxCreate === 'boolean' ? e.sandboxCreate : d.sandboxCreate,
    effectIntensity: clampNum(e.effectIntensity, d.effectIntensity, 0, 1),
  };
}

function parseWaterSettings(raw: Partial<WaterSettings> | undefined): WaterSettings {
  const w = raw ?? {};
  const d = DEFAULT_WATER_SETTINGS;
  return {
    requireSource: typeof w.requireSource === 'boolean' ? w.requireSource : d.requireSource,
    maxReserve: clampNum(w.maxReserve, d.maxReserve, 1.5, 6.0),
    forceStrength: clampNum(w.forceStrength, d.forceStrength, 0.4, 1.8),
    localFlowEnabled: typeof w.localFlowEnabled === 'boolean' ? w.localFlowEnabled : d.localFlowEnabled,
    effectIntensity: clampNum(w.effectIntensity, d.effectIntensity, 0, 1),
  };
}

function parsePortalsSettings(raw: Partial<PortalsSettings> | undefined): PortalsSettings {
  const p = raw ?? {};
  const d = DEFAULT_PORTALS_SETTINGS;
  const portalResolution: PortalResolutionMode =
    p.portalResolution === '512' || p.portalResolution === '768' || p.portalResolution === '1024'
      ? p.portalResolution
      : 'auto';
  return {
    range: clampNum(p.range, d.range, 20, 200),
    apertureWidth: clampNum(p.apertureWidth, d.apertureWidth, 0.8, 2.5),
    apertureHeight: clampNum(p.apertureHeight, d.apertureHeight, 0.8, 2.5),
    freeDistance: clampNum(p.freeDistance, d.freeDistance, 3, 30),
    momentumMode: p.momentumMode === 'stabilize' ? 'stabilize' : 'fling',
    reducedRoll: typeof p.reducedRoll === 'boolean' ? p.reducedRoll : d.reducedRoll,
    surfacePlacementEnabled:
      typeof p.surfacePlacementEnabled === 'boolean'
        ? p.surfacePlacementEnabled
        : d.surfacePlacementEnabled,
    portalResolution,
    recursionDepth: Math.round(clampNum(p.recursionDepth, d.recursionDepth, 0, 2)),
    effectIntensity: clampNum(p.effectIntensity, d.effectIntensity, 0.2, 1),
  };
}

function parseSizeSettings(raw: Partial<SizeSettings> | undefined): SizeSettings {
  const s = raw ?? {};
  const d = DEFAULT_SIZE_SETTINGS;
  const minPlayerScale = clampNum(s.minPlayerScale, d.minPlayerScale, 0.1, 0.5);
  const maxPlayerScale = clampNum(s.maxPlayerScale, d.maxPlayerScale, 2.0, 8.0);
  const minObjectScale = clampNum(s.minObjectScale, d.minObjectScale, 0.1, 0.5);
  const maxObjectScale = clampNum(s.maxObjectScale, d.maxObjectScale, 2.0, 6.0);
  return {
    minPlayerScale,
    maxPlayerScale,
    minObjectScale,
    maxObjectScale,
    range: clampNum(s.range, d.range, 15, 80),
    scaleRate: clampNum(s.scaleRate, d.scaleRate, 0.6, 2.5),
    massPolicy: s.massPolicy === 'fixed' ? 'fixed' : 'density',
    momentumPolicy: s.momentumPolicy === 'momentum' ? 'momentum' : 'preserve',
    carryScalePolicy: s.carryScalePolicy === 'fixed' ? 'fixed' : 'scaled',
    growthPush: typeof s.growthPush === 'boolean' ? s.growthPush : d.growthPush,
    effectIntensity: clampNum(s.effectIntensity, d.effectIntensity, 0.2, 1),
  };
}

function parseLightningSettings(raw: Partial<LightningSettings> | undefined): LightningSettings {
  const l = raw ?? {};
  const d = DEFAULT_LIGHTNING_SETTINGS;
  return {
    range: clampNum(l.range, d.range, 20, 90),
    chainCount: Math.round(clampNum(l.chainCount, d.chainCount, 1, 8)),
    conductivityWeight: clampNum(l.conductivityWeight, d.conductivityWeight, 0.4, 1.8),
    chargeStrength: clampNum(l.chargeStrength, d.chargeStrength, 0.4, 1.8),
    strikeRadius: clampNum(l.strikeRadius, d.strikeRadius, 2.0, 5.0),
    debounceSec: clampNum(l.debounceSec, d.debounceSec, 0.12, 0.4),
    reducedFlashes: typeof l.reducedFlashes === 'boolean' ? l.reducedFlashes : d.reducedFlashes,
    effectIntensity: clampNum(l.effectIntensity, d.effectIntensity, 0.2, 1),
  };
}

function parseExplosionSettings(raw: Partial<ExplosionSettings> | undefined): ExplosionSettings {
  const e = raw ?? {};
  const d = DEFAULT_EXPLOSION_SETTINGS;
  return {
    range: clampNum(e.range, d.range, 25, 100),
    blastRadius: clampNum(e.blastRadius, d.blastRadius, 3.0, 12.0),
    blastStrength: clampNum(e.blastStrength, d.blastStrength, 0.4, 1.8),
    structureDamage: typeof e.structureDamage === 'boolean' ? e.structureDamage : d.structureDamage,
    terrainCrater: typeof e.terrainCrater === 'boolean' ? e.terrainCrater : d.terrainCrater,
    occlusion: typeof e.occlusion === 'boolean' ? e.occlusion : d.occlusion,
    timedDelaySec: clampNum(e.timedDelaySec, d.timedDelaySec, 0, 5.0),
    selfRecoil: typeof e.selfRecoil === 'boolean' ? e.selfRecoil : d.selfRecoil,
    reducedFlashes: typeof e.reducedFlashes === 'boolean' ? e.reducedFlashes : d.reducedFlashes,
    effectIntensity: clampNum(e.effectIntensity, d.effectIntensity, 0.2, 1),
  };
}

function boundedOption(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function loadUserSettings(): UserSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_SETTINGS,
        superSpeed: { ...DEFAULT_SUPER_SPEED_SETTINGS },
        teleport: { ...DEFAULT_TELEPORT_SETTINGS },
        swap: { ...DEFAULT_SWAP_SETTINGS },
        phase: { ...DEFAULT_PHASE_SETTINGS },
        telekinesis: { ...DEFAULT_TELEKINESIS_SETTINGS },
        fire: { ...DEFAULT_FIRE_SETTINGS },
        air: { ...DEFAULT_AIR_SETTINGS },
        earth: { ...DEFAULT_EARTH_SETTINGS },
        water: { ...DEFAULT_WATER_SETTINGS },
        portals: { ...DEFAULT_PORTALS_SETTINGS },
        size: { ...DEFAULT_SIZE_SETTINGS },
        lightning: { ...DEFAULT_LIGHTNING_SETTINGS },
        explosion: { ...DEFAULT_EXPLOSION_SETTINGS },
        time: { ...DEFAULT_TIME_SETTINGS },
        matter: { ...DEFAULT_MATTER_SETTINGS },
        limitless: parseLimitlessSettings(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    const ability: ActiveAbility =
      parsed.ability === 'flight' ||
      parsed.ability === 'super-speed' ||
      parsed.ability === 'teleport' ||
      parsed.ability === 'swap' ||
      parsed.ability === 'intangibility' ||
      parsed.ability === 'telekinesis' ||
      parsed.ability === 'fire' ||
      parsed.ability === 'air' ||
      parsed.ability === 'earth' ||
      parsed.ability === 'water' ||
      parsed.ability === 'portals' ||
      parsed.ability === 'size' ||
      parsed.ability === 'lightning' ||
      parsed.ability === 'explosion' || parsed.ability === 'time' || parsed.ability === 'matter' || parsed.ability === 'limitless' || parsed.ability === 'clones'
        ? parsed.ability
        : 'dismantle';
    return {
      world: parseWorldPreferences(parsed.world),
      environmentGraphics: parseEnvironmentGraphics(parsed.environmentGraphics),
      bindings: parseControlBindings(parsed.bindings),
      hudMode: parsed.hudMode === 'minimal' || parsed.hudMode === 'detailed' ||
        parsed.hudMode === 'hidden' || parsed.hudMode === 'developer' ? parsed.hudMode : DEFAULT_SETTINGS.hudMode,
      hints: parsed.hints !== false,
      resourceNumbers: parsed.resourceNumbers === true,
      reducedMotion: parsed.reducedMotion === true,
      uiScale: clampNum(parsed.uiScale, 100, 90, 130),
      highContrast: parsed.highContrast === true,
      reducedFlashes: parsed.reducedFlashes === true,
      ambience: clampNum(parsed.ambience, .8, 0, 1),
      effectsVolume: clampNum(parsed.effectsVolume, 1, 0, 1),
      character: parsed.character === 'mage' ? 'mage' : 'adventurer',
      ability,
      sensitivity: clampNum(parsed.sensitivity, DEFAULT_SETTINGS.sensitivity, 0.0006, 0.006),
      fov: clampNum(parsed.fov, DEFAULT_SETTINGS.fov, 58, 88),
      cameraDistance: clampNum(parsed.cameraDistance, DEFAULT_SETTINGS.cameraDistance, 2.2, 6.8),
      cameraMotion: clampNum(parsed.cameraMotion, 1, 0, 1),
      bloomIntensity: clampNum(parsed.bloomIntensity, 1, 0, 2),
      renderScale: clampNum(parsed.renderScale, DEFAULT_SETTINGS.renderScale, 0.65, 1.0),
      flightDestruction: clampNum(parsed.flightDestruction, DEFAULT_SETTINGS.flightDestruction, 0, 2.5),
      quality:
        parsed.quality === 'low' || parsed.quality === 'medium' || parsed.quality === 'high'
          ? parsed.quality
          : DEFAULT_SETTINGS.quality,
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_SETTINGS.muted,
      volume: clampNum(parsed.volume, DEFAULT_SETTINGS.volume, 0, 1),
      reducedEffects:
        typeof parsed.reducedEffects === 'boolean'
          ? parsed.reducedEffects
          : DEFAULT_SETTINGS.reducedEffects,
      preferredView:
        parsed.preferredView === 'first' || parsed.preferredView === 'third'
          ? parsed.preferredView
          : DEFAULT_SETTINGS.preferredView,
      superSpeed: parseSuperSpeedSettings(parsed.superSpeed),
      teleport: parseTeleportSettings(parsed.teleport),
      swap: parseSwapSettings(parsed.swap, parsed.teleport?.passengerMaxDimension === undefined),
      phase: parsePhaseSettings(parsed.phase),
      telekinesis: parseTelekinesisSettings(parsed.telekinesis),
      fire: parseFireSettings(parsed.fire),
      air: parseAirSettings(parsed.air),
      earth: parseEarthSettings(parsed.earth),
      water: parseWaterSettings(parsed.water),
      portals: parsePortalsSettings(parsed.portals),
      size: parseSizeSettings(parsed.size),
      lightning: parseLightningSettings(parsed.lightning),
      explosion: parseExplosionSettings(parsed.explosion),
      time: {
        cooldown: boundedOption(parsed.time?.cooldown, 0, 60, 40),
        historySeconds: boundedOption(parsed.time?.historySeconds, 5, 20, 10),
        historyMemoryMb: boundedOption(parsed.time?.historyMemoryMb, 32, 128, 64),
        freezeLimit: Math.round(boundedOption(parsed.time?.freezeLimit, 1, 12, 12)),
        rewindEffects: parsed.time?.rewindEffects !== false,
      },
      limitless: parseLimitlessSettings(parsed.limitless),
      matter: {
        radius: boundedOption(parsed.matter?.radius, 4, 15, 5),
        range: boundedOption(parsed.matter?.range, 15, 70, 45),
        intensity: boundedOption(parsed.matter?.intensity, 15, 100, 55),
        waveSpeed: boundedOption(parsed.matter?.waveSpeed, 6, 35, 16),
        height: boundedOption(parsed.matter?.height, 1, 7, 3),
        fieldInterval: boundedOption(parsed.matter?.fieldInterval, 0.3, 1.5, 0.55),
        repairsPerTick: Math.round(boundedOption(parsed.matter?.repairsPerTick, 1, 2, 1)),
        repairMaterials: parsed.matter?.repairMaterials !== false,
        requireFragments: parsed.matter?.requireFragments === true,
        useOriginalPose: parsed.matter?.useOriginalPose === true,
      },
      clones: { ...DEFAULT_SETTINGS.clones, ...(typeof parsed.clones === 'object' && parsed.clones !== null ? parsed.clones : {}) },
    };
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      superSpeed: { ...DEFAULT_SUPER_SPEED_SETTINGS },
      teleport: { ...DEFAULT_TELEPORT_SETTINGS },
      swap: { ...DEFAULT_SWAP_SETTINGS },
      phase: { ...DEFAULT_PHASE_SETTINGS },
      telekinesis: { ...DEFAULT_TELEKINESIS_SETTINGS },
      fire: { ...DEFAULT_FIRE_SETTINGS },
      air: { ...DEFAULT_AIR_SETTINGS },
      earth: { ...DEFAULT_EARTH_SETTINGS },
      water: { ...DEFAULT_WATER_SETTINGS },
      portals: { ...DEFAULT_PORTALS_SETTINGS },
      size: { ...DEFAULT_SIZE_SETTINGS },
      lightning: { ...DEFAULT_LIGHTNING_SETTINGS },
      explosion: { ...DEFAULT_EXPLOSION_SETTINGS },
      time: { ...DEFAULT_TIME_SETTINGS },
      matter: { ...DEFAULT_MATTER_SETTINGS },
      limitless: parseLimitlessSettings(),
    };
  }
}

export function saveUserSettings(settings: UserSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export type AbilityId = ActiveAbility | 'shadow-monarch' | 'ten-shadows';

export interface AbilityCatalogEntry {
  id: AbilityId;
  name: string;
  family: string;
  available: boolean;
  accentHex: string;
  summary: string;
  details: string;
}

const plannedAbility = (
  id: AbilityId, name: string, family: string, accentHex: string, summary: string, details: string
): AbilityCatalogEntry => ({ id, name, family, accentHex, summary, details, available: false });

export const ABILITY_CATALOG: AbilityCatalogEntry[] = [
  {
    id: 'dismantle',
    name: 'Dismantle',
    family: 'Shrine Technique',
    available: true,
    accentHex: '#EABEC2',
    summary: 'Cut through objects and structures.',
    details:
      'Right-click to cycle slash forms. Tap Q to cast, or hold Q for Focus and queue up to five precision strokes.',
  },
  {
    id: 'limitless',
    name: 'Limitless',
    family: 'Spatial Infinity',
    available: true,
    accentHex: '#73B9FF',
    summary: 'Draw matter inward, drive it outward, or bore through it with Hollow Purple.',
    details:
      'Q or 1–3 selects Blue, Red or Hollow Purple. Set output with Alt+wheel, then tap or charge LMB to cast. X toggles Infinity.',
  },
  {
    id: 'fire',
    name: 'Fire Bending',
    family: 'Elemental Arts',
    available: true,
    accentHex: '#EE7B45',
    summary: 'Directed streams of searing flame, sweeping arcs, and fire waves.',
    details: 'LMB jabs or streams, RMB sweeps, hold Q for a wave, and X extinguishes. Select an extra form with Alt+wheel and hold Alt+LMB to cast it.',
  },
  {
    id: 'water',
    name: 'Water Bending',
    family: 'Elemental Arts',
    available: true,
    accentHex: '#5AC4E8',
    summary: 'Draw, shape, flow, and freeze living ribbons of water across districts and channels.',
    details: 'Hold Q to draw water. LMB whips or jets, RMB casts a wave, and X freezes or thaws. Alt+wheel selects Arms, Ring, or Sphere for Alt+LMB.',
  },
  {
    id: 'earth',
    name: 'Earth Bending',
    family: 'Elemental Arts',
    available: true,
    accentHex: '#C29A5C',
    summary: 'Draw physical stone paths, ramps and walls, then extend them or stack new work.',
    details: 'Q toggles construction. Pick Path, Ramp, or Wall with X and hold RMB to draw. Alt+wheel changes lift or height. Alt+Q sculpts ground, LMB launches stone.',
  },
  {
    id: 'air',
    name: 'Air Bending',
    family: 'Elemental Arts',
    available: true,
    accentHex: '#B6E8DF',
    summary: 'Channel swift visible wind ribbons, gusts, cyclones, and aerial hops.',
    details: 'Tap LMB for Palm Gust, hold LMB for Sustained Wind, hold RMB for Air Shield, hold/release Q for Cyclone, and press X for Air Burst Hop.',
  },
  {
    id: 'telekinesis',
    name: 'Telekinesis',
    family: 'Psychic Arts',
    available: true,
    accentHex: '#B294F5',
    summary: 'Lift, suspend, rotate, and hurl physical geometry at will.',
    details: 'Tap Q to lock or release an object, hold Q to sweep up to eight targets, scroll to tune distance, Alt+Mouse to rotate, LMB to push or charge-throw, RMB to drop, and X to toggle Kinetic Field.',
  },
  {
    id: 'teleport',
    name: 'Teleportation',
    family: 'Spatial Mobility',
    available: true,
    accentHex: '#C8C3F5',
    summary: 'Instantly move to a visible location.',
    details:
      'Tap Q for quick blink or hold Q for precision preview. Hold Alt for 3D air blink (scroll to tune distance), and press E to carry objects with you.',
  },
  {
    id: 'swap',
    name: 'Position Swap',
    family: 'Spatial Mobility',
    available: true,
    accentHex: '#E5B869',
    summary: 'Exchange places with an object or swap two objects.',
    details:
      'Tap Q for instant self exchange or hold Q for two-slot preview. Press X to lock target A, then X on B to exchange them remotely. Press E to carry or throw objects and swap mid-flight.',
  },
  {
    id: 'flight',
    name: 'Flight',
    family: 'Aerial Traversal',
    available: true,
    accentHex: '#A5E8EB',
    summary: 'Move freely through the air.',
    details: 'Q toggles flight. W / S follow your aim. Space rises, Ctrl / C descends, Shift boosts, and X brakes.',
  },
  {
    id: 'clones',
    name: 'Shadow Clones',
    family: 'Conjuration',
    available: true,
    accentHex: '#6F8BA6',
    summary: 'Distribute your consciousness across multiple independent physical bodies.',
    details: 'Q to manifest clones (LMB at target). N for Consciousness Network. Inhabit (H), exchange (X), observe (O), or recall clones.',
  },
  {
    id: 'ten-shadows',
    name: 'Ten Shadows',
    family: 'Shikigami Technique',
    available: false,
    accentHex: '#3B5C78',
    summary: 'Command ten distinct shikigami emerging from living shadow.',
    details:
      'Planned roster: Divine Dogs, Nue, Toad, Great Serpent, Max Elephant, Rabbit Escape, Round Deer, Piercing Ox, Tiger Funeral, and Mahoraga.',
  },
  {
    id: 'super-speed',
    name: 'Super Speed',
    family: 'Mobility',
    available: true,
    accentHex: '#E9C582',
    summary: 'Run at extreme speeds or slow your surroundings.',
    details: 'Hold Shift to sprint, Ctrl to brake, Q to toggle accelerated perception, and E / LMB / RMB to catch, carry, place, or throw physical props.',
  },
  {
    id: 'intangibility', name: 'Intangibility', family: 'Intangibility',
    available: true, accentHex: '#A7ECE2',
    summary: 'Pass through solid matter.',
    details: 'Q phases or materializes. X switches between Selective and Full. If you materialize inside matter, press Q to phase out.',
  },
  {
    id: 'explosion',
    name: 'Explosion Manipulation',
    family: 'Force',
    available: true,
    accentHex: '#ECAC7D',
    summary: 'Shape localized pressure bursts, directional shock cones, and timed charges.',
    details: 'Tap LMB for Point Burst, hold LMB for Charged Blast, RMB for Directional Blast, Q to place Charges (max 6), and X / Shift+X to Detonate or Clear.',
  },
  {
    id: 'lightning',
    name: 'Lightning Manipulation',
    family: 'Elemental Arts',
    available: true,
    accentHex: '#C8C4FF',
    summary: 'Direct crisp bolts, conductive chains, continuous arcs, and sky strikes.',
    details: 'Tap LMB for Lightning Bolt, hold LMB for Continuous Arc, RMB for Chain Lightning, hold/release Q for Sky Strike, and X for Electrical Pulse.',
  },
  {
    id: 'size',
    name: 'Size Manipulation',
    family: 'Transformation',
    available: true,
    accentHex: '#E9BC98',
    summary: 'Scale yourself and physical objects with real mass and clearance.',
    details: 'Press Q to switch Self / Object target, hold LMB to Grow, hold RMB to Shrink, X to restore 1x, and [ ] or Alt+Scroll to step scale.',
  },
  {
    id: 'portals',
    name: 'Portals',
    family: 'Spatial Arts',
    available: true,
    accentHex: '#91C6C9',
    summary: 'Open linked two-way passages that preserve identity and momentum.',
    details: 'LMB places Portal A, RMB places Portal B (hold to preview, wheel adjusts distance), Q toggles Surface / Free-Standing, X closes pair, E carries objects through.',
  },
  {
    id: 'time', name: 'Time Manipulation', family: 'Temporal Arts', available: true, accentHex: '#D6C8A1',
    summary: 'Suspend the world, freeze individual objects, or rewind recent history.',
    details: 'Q stops or resumes time. LMB freezes or thaws a target. Hold RMB and scroll to rewind the world. Alt+X rewinds yourself, and Shift+X rewinds a loose object.',
  },
  {
    id: 'matter', name: 'Matter Manipulation', family: 'Transformation', available: true, accentHex: '#E4BC76',
    summary: 'Disassemble, rebuild and reshape the world with direct control over matter.',
    details: 'X cycles modes. Alt+wheel or brackets select a technique. LMB applies it, Q activates area effects, and RMB cancels.',
  },
  plannedAbility('shadow-monarch', 'Shadow Monarch', 'Conjuration', '#C3A8D7',
    'Collect and command a shadow army.', 'Store and redeploy extracted shadows after combat.'),
];

export const CONFIG = {
  flight: {
    cruiseSpeed: 18,
    boostSpeed: 55,
    cruiseVertical: 15,
    boostVertical: 35,
    cruiseAccel: 45,
    boostAccel: 95,
    hoverDecel: 65,
    brakeDecel: 140,
    reversalAccel: 110,
    takeoffHeight: 1.05,
    takeoffSpeed: 4.6,
    landingSpeed: 3.8,
    impactSpeed: 30,
    altitudeLimit: 120,
    edgeInset: 7,
    edgeFadeDistance: 25,
    altitudeFadeDistance: 14,
    cruiseFov: 4,
    boostFov: 10,
    cruisePullback: 0.7,
    boostPullback: 1.8,
  },
  superSpeed: {
    accel: 45,
    walkAccel: 34,
    decel: 75,
    brakeDecel: 180,
    turnAccel: 130,
    airControl: 0.35,
    momentumJumpBoost: 3.2,
    gravity: -12.6,
    wallEnterSpeed: 14,
    wallExitSpeed: 9,
    wallMaxDurationSec: 2.8,
    wallVerticalSpeed: 22,
    wallGravity: -3.4,
    wallJumpOutSpeed: 11.2,
    wallJumpUpSpeed: 7.4,
    wallReattachCooldownSec: 0.22,
    waterEnterSpeed: 15,
    waterExitSpeed: 10,
    maxFovKick: 10,
    maxPullback: 1.15,
    perceptionEnterSec: 0.15,
    perceptionExitSec: 0.22,
    edgeInset: 6,
  },
  teleport: {
    holdThresholdMs: 120,
    minCastDistance: 0.5,
    minSupportNormalY: 0.68,
    minFootprintNormalY: 0.64,
    minFootprintHits: 3,
    capsuleClearanceMargin: 0.015,
    surfaceSeparation: 0.024,
    ledgeSearchRadii: [0.34, 0.64] as const,
    ledgeMaxStepUp: 1.5,
    airDistanceStep: 2.0,
    minAirDistance: 4.0,
    maxAirDistance: 60.0,
    altitudeLimit: 120,
    edgeInset: 6,
    maxDynamicSupportLinSpeed: 4.0,
    maxDynamicSupportAngSpeed: 3.0,
    minDynamicSupportSize: 0.55,
    maxMovingTargetDrift: 0.4,
  },
  swap: {
    holdThresholdMs: 120,
    maxTransferSpeed: 50,
    maxShapesPerBody: 16,
    supportedSkin: 0.015,
    playerSkin: 0.024,
    maxSlopeLift: 0.05,
    supportProbeDown: 0.14,
    minDynamicSupportMass: 0.15,
    minPropSupportNormalY: 0.55,
    rangeGraceMs: 500,
    assistAngleNarrowDeg: 1.8,
    assistAngleStandardDeg: 3.2,
    edgeInset: 6,
    altitudeLimit: 120,
  },
  carry: {
    reachDist: 2.15,
    extendedReachDist: 2.65,
    maxDim: 1.65,
    minDim: 0.08,
    maxMass: 5.2,
    lightMassThreshold: 0.85,
    mediumMassThreshold: 2.8,
    lightSpeedCapMult: 0.8,
    mediumSpeedCapMult: 0.5,
    acquireBlendSec: 0.10,
    throwChargeMaxSec: 0.55,
    minThrowSpeed: 6.5,
    maxThrowSpeed: 24.0,
    maxTotalThrowSpeed: 38.0,
    playerVelInheritThrow: 0.30,
    maxDropInheritSpeed: 2.0,
    snagAutoDropDist: 1.35,
    placeReachDist: 2.7,
    placeMinNormalY: 0.72,
  },
  world: {
    size: WORLD_BOUNDS.size, halfSize: WORLD_BOUNDS.halfSize, chunkSize: VALLEY.chunkSize, waterLevel: VALLEY.waterLevel,
    spawnPos: LEGACY_VALLEY ? VALLEY.spawn : DISTRICT_SPAWN,
    spawnLookAt: LEGACY_VALLEY ? [0, 3, 0] as const : DISTRICT_LOOK_AT,
    villageCenter: VALLEY.square, ruinsCenter: REGIONS.ruins.center,
    spellFieldCenter: REGIONS.field.center, bridgeCenter: REGIONS.crossing.center,
    pondCenter: VALLEY.lake.center, forestCenter: REGIONS.woods.center,
  },
  palette: {
    skyZenith: 0x458cd1,
    skyMid: 0x86c6eb,
    skyHorizon: 0xd5e8f5,
    fog: 0xb4ced6,
    grassSunlit: 0x829563,
    grassShadow: 0x496345,
    stone: 0xe6d6b8,
    roofTile: 0xa95e49,
    timber: 0x78533b,
    iron: 0x6f7e8a,
    magicAccent: 0x71d7df,
    focusCyan: 0x79dce6,
    uiInk: 0x243847,
    parchment: 0xf2e7cf,
    goldTrim: 0xc6a16d,
    slashCyan: 0x9de2ff,
    slashOutline: 0x132033,
    accentRose: 0xd96b7e,
  },
  player: {
    eyeHeight: 1.62,
    capsuleRadius: 0.32,
    capsuleHalfHeight: 0.54,
    walkSpeed: 4.5,
    sprintSpeed: 8.2,
    jumpSpeed: 5.3,
    gravity: -12.0,
    groundAccel: 28,
    groundDecel: 32,
    airControl: 0.34,
    coyoteMs: 110,
    jumpBufferMs: 110,
    mouseSensitivity: 0.002,
    pitchLimitRad: (82 * Math.PI) / 180,
    thirdPersonMinPitch: (-62 * Math.PI) / 180,
    thirdPersonMaxPitch: (72 * Math.PI) / 180,
    thirdPersonDefaultDist: 3.5,
    thirdPersonMinDist: 2.2,
    thirdPersonMaxDist: 6.8,
    thirdPersonPivotHeight: 1.38,
    thirdPersonShoulderOffset: 0.38,
    headBobFreq: 9.2,
    headBobAmp: 0.018,
    fixedDt: 1 / 60,
  },
  casting: {
    holdThresholdMs: 180,
    focusMaxMs: 5000,
    focusTimeScale: 0.05,
    recoveryRampMs: 110,
    postReleaseMoveLockMs: 120,
    quick: {
      maxGestures: 1,
      range: 25,
      energyCost: 8,
      cooldownMs: 600,
      travelSpeed: 165,
      tolerancePx: 20,
      ndcA: { x: -0.44, y: 0 },
      ndcB: { x: 0.44, y: 0 },
    },
    focus: {
      maxGestures: 5,
      range: 35,
      baseEnergyCost: 10,
      perSlashEnergyCost: 8,
      cooldownMs: 4000,
      travelSpeed: 165,
      minStrokePx: 14,
      minEffectiveFracOfMinDim: 0.44,
      maxEffectiveBoostPx: 340,
      endpointTolerancePx: 24,
    },
    energy: {
      max: 100,
      regenPerSec: 12,
      regenDelayMs: 750,
    },
  },
  physics: {
    fixedDt: 1 / 60,
    maxRealDt: 0.05,
    maxStepsPerFrame: 5,
    gravity: { x: 0, y: -9.81, z: 0 },
    ccdSpeedThreshold: 4.5,
    ccdSmallVolumeThreshold: 0.06,
    separationOffset: 0.001,
    separationImpulseSpeed: 0.085,
  },
  impact: {
    flightMass: 6.4,
    sweepContacts: 5,
    contactSeparationTicks: 2,
    minFractureSpeed: 12,
    minSecondarySpeed: 9,
    maxSecondaryDepth: 2,
    fracturesPerFrame: 3,
    maxDebrisSpeed: 37,
    resistance: { wood: 1200, concrete: 2940, metal: 5200, plaster: 1860, tile: 1320, glass: 52 },
  },
  slicer: {
    minVolume: 0.001,
    minThickness: 0.022,
    volumeConservationTol: 0.018,
    maxActiveFragments: 160,
    maxDynamicBodies: LEGACY_VALLEY ? 260 : 320,
    maxNewPiecesPerCast: 40,
    maxHitsPerSlash: 12,
  },
  materials: {
    concrete: { density: 2.4, friction: 0.65, restitution: 0.05 },
    wood: { density: 0.7, friction: 0.52, restitution: 0.1 },
    metal: { density: 7.8, friction: 0.45, restitution: 0.08 },
  },
  vfx: {
    baseFov: 68,
    focusFov: 65,
    releaseFovKick: 1.1,
    maxDustParticles: 280,
    slashTailFadeMs: 65,
  },
  audio: {
    masterGain: 0.32,
  },
  debug: {
    unlimitedEnergy: false,
    showDebugHud: false,
  },
};
