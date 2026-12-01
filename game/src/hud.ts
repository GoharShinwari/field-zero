import { aimedHudControls, resolveAbilityHudControls } from './abilityHudControls';
import type { HudControlContext } from './abilityHudControls';
import { alternateControlKeys, controlCopy, controlDefaults, controlKeyLabel } from './controlBindings';
import type { SharedControl } from './controlBindings';
import { AbilityLoadout, wheelMarkup } from './abilityLoadout';
import { ABILITY_META, drawAbilityPreview, renderKeycaps } from './abilityMeta';
import { getAbilityPreviewSpec } from './abilityPreviews';
import { abilityGlyph } from './abilityGlyphs';
import { LEGACY_VALLEY, WORLD_NAME } from './districtLayout';
import { MapPose, WorldToolsUi, worldToolsMarkup } from './worldToolsUi';
import { foundationMarkup } from './foundationUi';
import { PlayNotices, playerFeedback, updateText } from './playFeedback';
import type { NoticeKind } from './playFeedback';
import { PlacementChoice, ValleySetup } from './worldObjects';
import { CastingSystem } from './casting';
import {
  ABILITY_CATALOG,
  ActiveAbility,
  AbilityCatalogEntry,
  CHARACTERS,
  CharacterId,
  CONFIG,
  DEFAULT_SETTINGS,
  EnvironmentGraphics,
  DEFAULT_PHASE_SETTINGS,
  DEFAULT_AIR_SETTINGS,
  DEFAULT_EARTH_SETTINGS,
  DEFAULT_FIRE_SETTINGS,
  DEFAULT_PORTALS_SETTINGS,
  DEFAULT_SIZE_SETTINGS,
  DEFAULT_LIGHTNING_SETTINGS,
  DEFAULT_EXPLOSION_SETTINGS,
  DEFAULT_WATER_SETTINGS,
  DEFAULT_SUPER_SPEED_SETTINGS,
  DEFAULT_SWAP_SETTINGS,
  DEFAULT_TELEKINESIS_SETTINGS,
  DEFAULT_TELEPORT_SETTINGS,
  PhasePolicy,
  PortalMomentumMode,
  PortalResolutionMode,
  QUALITY_PRESETS,
  QualityPreset,
  SuperSpeedVfxStyle,
  SwapAssistMode,
  SwapMomentumMode,
  SwapSlotAlignment,
  TeleportMomentumMode,
  TeleportPreviewDetail,
  UserSettings,
  ViewMode,
} from './config';
import { FlightMotion } from './flight';
import { menuMarkup } from './menuMarkup';
import { CarryHudSnapshot } from './physicalCarry';
import { PhysicsRegistry } from './physics';
import type { PhaseState } from './player';
import { SuperSpeedMotion } from './superSpeed';
import { SwapHudSnapshot } from './swap';
import { AirHudSnapshot } from './airBending';
import { EarthHudSnapshot } from './earthBending';
import { FireHudSnapshot } from './fireBending';
import { WaterHudSnapshot } from './waterBending';
import { PortalHudSnapshot } from './portals';
import { SizeHudSnapshot } from './sizeManipulation';
import { LightningHudSnapshot } from './lightning';
import type { TimeManipulation } from './timeManipulation';
import type { MatterReconstruction } from './matterReconstruction';
import { ExplosionHudSnapshot } from './explosion';
import {
  CloneIntent,
  CloneNetworkHudSnapshot,
  DEFAULT_CLONE_SETTINGS,
  ReleaseBehavior,
} from './shadowClones';
import { LimitlessController, SPATIAL_NAMES } from './limitless';
import { EXTREME_LIMITLESS_SETTINGS, LIMITLESS_RANGES, LIMITLESS_TOGGLES, parseLimitlessSettings } from './limitlessSettings';
import { TelekinesisHudSnapshot } from './telekinesis';
import { TeleportHudSnapshot } from './teleport';

const restorationSettings = {
  time: {
    title: 'Time Manipulation',
    sliders: [
      ['cooldown', 'Stop cooldown', 0, 60, ' s'],
      ['historySeconds', 'History duration', 5, 20, ' s'],
      ['historyMemoryMb', 'History memory', 32, 128, ' MB'],
      ['freezeLimit', 'Selective freeze limit', 1, 12, ''],
    ],
    toggles: [['rewindEffects', 'Historical silhouettes']],
  },
  matter: {
    title: 'Matter Manipulation',
    sliders: [
      ['radius', 'Effect radius / wave width', 4, 15, ' m'],
      ['range', 'Aim and wave range', 15, 70, ' m'],
      ['intensity', 'Disassembly and structural intensity', 15, 100, '%'],
      ['height', 'Formation height', 1, 7, ' m'],
      ['waveSpeed', 'Wave speed', 6, 35, ' m/s'],
      ['fieldInterval', 'Field pulse interval', .3, 1.5, ' s'],
      ['repairsPerTick', 'Roots repaired per tick', 1, 2, ''],
    ],
    toggles: [
      ['repairMaterials', 'Repair heat, char, and wear'],
      ['requireFragments', 'Require original fragments'],
      ['useOriginalPose', 'Use original pose for loose objects'],
    ],
  },
} as const;
const restorationModes = ['time', 'matter'] as const;

export type FrontScreen = 'title' | 'archive';
type MenuScreen = FrontScreen | 'character' | 'pause' | 'sandbox' | 'npcs' | 'foundation' | 'settings' | 'world' | 'map' | 'spawn' | 'confirm' | 'photo' | 'lock' | 'wheel' | 'none';
const phaseRanges = [
  { key: 'speed', label: 'Full Phase speed', min: 3, max: 25, unit: ' m/s', scale: 1 },
  { key: 'sprint', label: 'Full Phase sprint', min: 5, max: 40, unit: ' m/s', scale: 1 },
  { key: 'depth', label: 'Maximum depth', min: 10, max: 60, unit: ' m', scale: 1 },
  { key: 'radius', label: 'Ejection radius', min: 1, max: 8, unit: ' m', scale: 1 },
  { key: 'effects', label: 'Spectral effects', min: 0, max: 100, unit: '%', scale: 100 },
  { key: 'audio', label: 'Spectral audio', min: 0, max: 100, unit: '%', scale: 100 },
] as const;

const phaseToggles = [
  { key: 'carry', label: 'Extend phase to held objects' },
  { key: 'vision', label: 'Local cutaway and surface grid' },
  { key: 'reducedMotion', label: 'Reduced spectral motion' },
] as const;

const tkRanges = [
  { key: 'acquisitionRange', label: 'Acquisition range', min: 20, max: 120, step: 5, unit: ' m', scale: 1 },
  { key: 'maxGripDistance', label: 'Max grip distance', min: 10, max: 60, step: 2, unit: ' m', scale: 1 },
  { key: 'maxTargets', label: 'Max simultaneous targets', min: 1, max: 12, step: 1, unit: '', scale: 1 },
  { key: 'maxTotalMass', label: 'Total lifting capacity', min: 100, max: 2500, step: 50, unit: '', scale: 1 },
  { key: 'throwSpeed', label: 'Max throw speed', min: 15, max: 70, step: 1, unit: ' m/s', scale: 1 },
  { key: 'forceStrength', label: 'Force strength', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'fieldRadius', label: 'Field radius', min: 3, max: 16, step: 0.5, unit: ' m', scale: 1 },
  { key: 'effectIntensity', label: 'Telekinesis VFX', min: 0, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const tkToggles = [
  { key: 'maintainLos', label: 'Require line of sight during hold' },
] as const;

const fireRanges = [
  { key: 'heatOutput', label: 'Heat output', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'spreadRadius', label: 'Fire spread radius', min: 4, max: 24, step: 1, unit: ' m', scale: 1 },
  { key: 'waveRange', label: 'Max wave range', min: 16, max: 40, step: 1, unit: ' m', scale: 1 },
  { key: 'effectIntensity', label: 'Fire VFX', min: 0, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const fireToggles = [
  { key: 'spreadEnabled', label: 'Bounded ground fire spread' },
  { key: 'blueFlame', label: 'Cosmetic blue flame' },
] as const;

const airRanges = [
  { key: 'gustStrength', label: 'Wind force strength', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'vortexRadius', label: 'Cyclone radius', min: 2, max: 10, step: 0.5, unit: ' m', scale: 1 },
  { key: 'vortexDuration', label: 'Cyclone duration', min: 2, max: 8, step: 0.5, unit: ' s', scale: 1 },
  { key: 'hopImpulse', label: 'Air burst hop impulse', min: 5, max: 16, step: 0.5, unit: ' m/s', scale: 1 },
  { key: 'effectIntensity', label: 'Air VFX', min: 0, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const airToggles = [
  { key: 'groundedHopOnly', label: 'Require grounded for Air Burst Hop' },
] as const;

const earthRanges = [
  { key: 'sourceRange', label: 'Source range', min: 12, max: 50, step: 2, unit: ' m', scale: 1 },
  { key: 'editRadius', label: 'Sculpt / pillar radius', min: 1.5, max: 8, step: 0.5, unit: ' m', scale: 1 },
  { key: 'editHeight', label: 'Sculpt height / depth', min: 1, max: 5, step: 0.5, unit: ' m', scale: 1 },
  { key: 'constructionWidth', label: 'Construction width', min: 1.2, max: 4, step: .2, unit: ' m', scale: 1 },
  { key: 'constructionThickness', label: 'Construction thickness', min: .24, max: .8, step: .04, unit: ' m', scale: 1 },
  { key: 'constructionSegment', label: 'Construction segment length', min: 1.2, max: 2.4, step: .2, unit: ' m', scale: 1 },
  { key: 'constructionRate', label: 'Construction rate', min: 2, max: 6, step: 1, unit: ' / s', scale: 1 },
  { key: 'constructionSmoothing', label: 'Construction turn smoothing', min: 0, max: 70, step: 5, unit: '%', scale: 100 },
  { key: 'constructionSpan', label: 'Construction span before needing support', min: 3, max: 12, step: .2, unit: ' m', scale: 1 },
  { key: 'effectIntensity', label: 'Earth VFX', min: 0, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const earthToggles = [
  { key: 'terrainEditEnabled', label: 'Enable real terrain sculpting' },
  { key: 'structureProtection', label: 'Protect building foundations' },
  { key: 'sandboxCreate', label: 'Sandbox stone creation without source' },
] as const;

const waterRanges = [
  { key: 'maxReserve', label: 'Water reserve capacity', min: 1.5, max: 6, step: 0.5, unit: ' m³', scale: 1 },
  { key: 'forceStrength', label: 'Water stream force', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'effectIntensity', label: 'Water & ice VFX', min: 0, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const waterToggles = [
  { key: 'requireSource', label: 'Require river / pool water source' },
  { key: 'localFlowEnabled', label: 'Surface water flow' },
] as const;

const portalsRanges = [
  { key: 'range', label: 'Placement range', min: 20, max: 200, step: 5, unit: ' m', scale: 1 },
  { key: 'apertureWidth', label: 'Aperture horizontal radius', min: 0.8, max: 2.5, step: 0.05, unit: ' m', scale: 1 },
  { key: 'apertureHeight', label: 'Aperture vertical radius', min: 0.8, max: 2.5, step: 0.05, unit: ' m', scale: 1 },
  { key: 'freeDistance', label: 'Free-standing distance', min: 3, max: 30, step: 0.5, unit: ' m', scale: 1 },
  { key: 'recursionDepth', label: 'View recursion depth', min: 0, max: 2, step: 1, unit: '', scale: 1 },
  { key: 'effectIntensity', label: 'Portal VFX', min: 20, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const portalsToggles = [
  { key: 'surfacePlacementEnabled', label: 'Allow surface-mounted portals' },
  { key: 'reducedRoll', label: 'Horizon roll comfort (lock roll)' },
] as const;

const sizeRanges = [
  { key: 'minPlayerScale', label: 'Min self scale', min: 0.15, max: 0.75, step: 0.05, scale: 1, unit: 'x' },
  { key: 'maxPlayerScale', label: 'Max self scale', min: 1.5, max: 4.0, step: 0.25, scale: 1, unit: 'x' },
  { key: 'minObjectScale', label: 'Min object scale', min: 0.15, max: 0.75, step: 0.05, scale: 1, unit: 'x' },
  { key: 'maxObjectScale', label: 'Max object scale', min: 1.5, max: 4.0, step: 0.25, scale: 1, unit: 'x' },
  { key: 'range', label: 'Target range', min: 10, max: 35, step: 1, scale: 1, unit: ' m' },
  { key: 'scaleRate', label: 'Continuous scale speed', min: 0.4, max: 2.0, step: 0.1, scale: 1, unit: 'x/s' },
  { key: 'effectIntensity', label: 'Spatial pulse intensity', min: 0.2, max: 1.5, step: 0.05, scale: 100, unit: '%' },
] as const;

const sizeToggles = [
  { key: 'growthPush', label: 'Push light nearby props when growing' },
] as const;

const lightningRanges = [
  { key: 'range', label: 'Strike range', min: 20, max: 90, step: 5, unit: ' m', scale: 1 },
  { key: 'chainCount', label: 'Max chain hops', min: 1, max: 8, step: 1, unit: '', scale: 1 },
  { key: 'conductivityWeight', label: 'Conductivity bias', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'chargeStrength', label: 'Charge & arc power', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'strikeRadius', label: 'Sky strike radius', min: 2.0, max: 5.0, step: 0.25, unit: ' m', scale: 1 },
  { key: 'debounceSec', label: 'Cast debounce', min: 12, max: 40, step: 2, unit: ' s', scale: 100 },
  { key: 'effectIntensity', label: 'Lightning VFX', min: 20, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const lightningToggles = [
  { key: 'reducedFlashes', label: 'Reduce high-contrast arc flashes' },
] as const;

const explosionRanges = [
  { key: 'range', label: 'Targeting range', min: 25, max: 100, step: 5, unit: ' m', scale: 1 },
  { key: 'blastRadius', label: 'Base blast radius', min: 3.0, max: 12.0, step: 0.5, unit: ' m', scale: 1 },
  { key: 'blastStrength', label: 'Pressure strength', min: 40, max: 180, step: 5, unit: '%', scale: 100 },
  { key: 'timedDelaySec', label: 'Placed charge timer (0 = Manual)', min: 0, max: 5.0, step: 0.5, unit: ' s', scale: 1 },
  { key: 'effectIntensity', label: 'Explosion VFX', min: 20, max: 100, step: 5, unit: '%', scale: 100 },
] as const;

const explosionToggles = [
  { key: 'structureDamage', label: 'Localized structural fracture & collapse' },
  { key: 'terrainCrater', label: 'Create craters in editable terrain' },
  { key: 'occlusion', label: 'Wall & obstacle blast occlusion' },
  { key: 'selfRecoil', label: 'Blast recoil on player' },
  { key: 'reducedFlashes', label: 'Reduce core blast flashes' },
] as const;

const cloneRanges = [
  { key: 'maxClones', label: 'Max clone count', min: 1, max: 12, step: 1, unit: '', scale: 1 },
  { key: 'defaultSummonCount', label: 'Default summon quantity', min: 1, max: 6, step: 1, unit: '', scale: 1 },
  { key: 'cloneDurability', label: 'New clone durability', min: 25, max: 200, step: 25, unit: '%', scale: 100 },
] as const;

const cloneToggles = [
  { key: 'autonomyEnabled', label: 'Autonomous clone behavior' },
  { key: 'friendlyFire', label: 'Damage connected bodies with your own attacks' },
  { key: 'emergencySuccession', label: 'Auto-succession on active body defeat' },
  { key: 'wakeOnDisturbance', label: 'Wake dormant clones on disturbance' },
  { key: 'showBodyMarkers', label: 'Show world body markers' },
  { key: 'transitionEffects', label: 'Consciousness transition effects' },
  { key: 'recallInstant', label: 'Instantaneous recall' },
] as const;

export type CloneHudAction =
  | { type: 'manifest'; count?: number }
  | { type: 'inhabit'; id: number }
  | { type: 'exchange'; id: number }
  | { type: 'observe'; id: number }
  | { type: 'stop-observe' }
  | { type: 'sleep'; id: number }
  | { type: 'awaken'; id: number }
  | { type: 'sleep-all' }
  | { type: 'awaken-all' }
  | { type: 'recall'; id: number }
  | { type: 'recall-all' }
  | { type: 'rejoin'; id: number }
  | { type: 'rejoin-all' }
  | { type: 'reserve'; id: number | null }
  | { type: 'intent'; id: number; intent: CloneIntent }
  | { type: 'sync'; id: number }
  | { type: 'select'; id: number }
  | { type: 'close-network' };

export interface HudCallbacks {
  onEnterValley: (ability: ActiveAbility) => void;
  onReturnToSpawn: (point?: readonly [number, number, number], label?: string) => void;
  onResume: () => void;
  onPlayWithoutCapture: () => void;
  onInterfaceActivate: (primary: boolean) => void;
  onReset: () => void;
  onClearLocalProps: () => void;
  onExitToMenu: (screen: FrontScreen) => void;
  onSettingsChanged: (next: UserSettings) => void;
  onPreviewRotate: (dx: number, dy: number) => void;
  onPreviewZoom: (amount: number) => void;
  onPlace: (choice: PlacementChoice) => void;
  onSetup: (choice: ValleySetup) => void;
  onPhoto: (active: boolean) => void;
  onPhotoCapture: () => void;
  currentMinute: () => number;
  setWorldTime: (minute: number) => void;
  onNpcAction?: (action: { type: 'spawn-op' | 'spawn-surv' | 'spawn-trio' | 'spawn-hostile' | 'spawn-target' |
    'populate' | 'cmd-wander' | 'cmd-follow' | 'cmd-stand' | 'cmd-waypoint' | 'cmd-flee' | 'revive-all' |
    'dismiss-all' | 'reactive' | 'invulnerable' | 'aggression' | 'durability' | 'cap' | 'refresh'; value?: number | boolean }) => void;
  onCloneAction?: (action: CloneHudAction) => void;
}

export class HudManager {
  private root: HTMLElement;
  private canvasEl: HTMLCanvasElement;
  private callbacks: HudCallbacks;
  private settings: UserSettings;
  public menuScreen: MenuScreen = 'title';
  public previewAbility: string;
  private previewRaf = 0;
  private previewEpochMs = performance.now();
  private previewTechniqueId: string | undefined = undefined;
  private previewCanvas?: HTMLCanvasElement;
  private previewContext?: CanvasRenderingContext2D | null;
  private previewEntry?: AbilityCatalogEntry;
  private readonly reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  private enterButton!: HTMLButtonElement;
  private techniqueName!: HTMLElement;
  private flightPanel!: HTMLElement;
  private flightPhase!: HTMLElement;
  private flightSpeed!: HTMLElement;
  private flightAltitude!: HTMLElement;
  private flightBoundary!: HTMLElement;
  private flightGauge!: HTMLElement;

  private speedPanel!: HTMLElement;
  private speedPhaseEl!: HTMLElement;
  private speedValueEl!: HTMLElement;
  private speedGaugeEl!: HTMLElement;
  private speedPerceptionEl!: HTMLElement;
  private speedTimerEl!: HTMLElement;
  private carryPromptEl!: HTMLElement;
  private carryChargeTrackEl!: HTMLElement;
  private carryChargeFillEl!: HTMLElement;

  private teleportPanel!: HTMLElement;
  private teleportPhaseEl!: HTMLElement;
  private teleportDistEl!: HTMLElement;
  private teleportDistUnitEl!: HTMLElement;
  private teleportGaugeEl!: HTMLElement;
  private teleportAirMetaEl!: HTMLElement;
  private teleportMomMetaEl!: HTMLElement;
  private teleportReadinessEl!: HTMLElement;
  private teleportReadinessArcEl!: SVGCircleElement;
  private teleportReticlePillEl!: HTMLElement;
  private teleportReticleSubEl!: HTMLElement;

  private spectralInstrument!: HTMLElement;
  private spectralState!: HTMLElement;
  private spectralNav!: HTMLElement;
  private spectralNotice!: HTMLElement;
  private swapPanel!: HTMLElement;
  private swapPhaseEl!: HTMLElement;
  private swapDistEl!: HTMLElement;
  private swapDistUnitEl!: HTMLElement;
  private swapGaugeEl!: HTMLElement;
  private swapMomMetaEl!: HTMLElement;
  private swapAlignMetaEl!: HTMLElement;
  private swapReadinessEl!: HTMLElement;
  private swapReadinessArcEl!: SVGCircleElement;
  private swapReticlePillEl!: HTMLElement;
  private swapPairPillEl!: HTMLElement;
  private swapReticleSubEl!: HTMLElement;

  private part2Panel!: HTMLElement;
  private part2PhaseEl!: HTMLElement;
  private part2ReadoutValEl!: HTMLElement;
  private part2ReadoutUnitEl!: HTMLElement;
  private part2GaugeEl!: HTMLElement;
  private part2MetaLeftEl!: HTMLElement;
  private part2MetaRightEl!: HTMLElement;
  private part2ReticlePillEl!: HTMLElement;
  private part2ReticleSubEl!: HTMLElement;
  private part2HintsEl!: HTMLElement;

  private cloneRosterEl!: HTMLElement;
  private cloneObserveBannerEl!: HTMLElement;
  private cloneNetworkModalEl!: HTMLElement;
  public cloneNetworkOpen = false;

  private gameplayHudEl!: HTMLDivElement;
  private focusVignetteEl!: HTMLDivElement;
  private focusOverlayEl!: HTMLDivElement;
  private focusSvg!: SVGSVGElement;
  private focusProgress!: HTMLElement;
  private focusTimerText!: HTMLSpanElement;
  private focusCountText!: HTMLSpanElement;
  private focusCostText!: HTMLSpanElement;
  private focusIntent!: HTMLElement;
  private focusSlots!: HTMLElement;
  private focusDrawing = '';
  private locationText!: HTMLElement;

  private crosshairEl!: HTMLDivElement;
  private notices!: PlayNotices;
  private latestFeedback = '';
  private latestFeedbackUntil = 0;
  private activeHudAbility?: ActiveAbility;
  private guidanceTimer = 0;
  private switchHint!: HTMLElement;
  private actionHud!: HTMLElement;
  private actionLabel!: HTMLElement;
  private actionValue!: HTMLElement;
  private actionTrack!: HTMLElement;
  private actionFill!: HTMLElement;
  private abilityControlsEl!: HTMLElement;
  private displayedControlAbility?: ActiveAbility;
  private displayedControlContext?: HudControlContext;
  private tutorialPrompt!: HTMLElement;
  private tutorialStep = 0;
  private lastOutput = '';
  private lastTimeMessage = '';
  private lastMatterWarning = '';
  private lastLimitlessWarning = '';
  private outputUntil = 0;
  private cloneRosterKey = '';
  private cloneMenuKey = '';
  private carryPromptKey = '';
  private get detailedHud(): boolean {
    return this.settings.hudMode === 'detailed' || this.settings.hudMode === 'developer';
  }
  private readonly seenHints = new Set<ActiveAbility>();
  private mapReturn: 'pause' | 'sandbox' | 'settings' = 'sandbox';
  private viewPillEl!: HTMLSpanElement;

  private energyFillEl!: HTMLDivElement;
  private energyNumEl!: HTMLSpanElement;
  private abilityBadgeEl!: HTMLDivElement;
  private cooldownSweepEl!: HTMLDivElement;
  private cooldownTextEl!: HTMLSpanElement;
  private muteBadgeEl!: HTMLSpanElement;

  private renderCalls = 0;
  private renderTriangles = 0;
  private debugEl!: HTMLDivElement;
  private debugShortcut = false;
  private debugVisible = false;
  private nextDebugUpdate = 0;
  private debugCollider = '';
  public get inspectingPhysics(): boolean { return this.debugVisible; }
  public showDebugCollider(description: string): void { this.debugCollider = description; }
  private smoothedFps = 60;

  private startOverlayEl!: HTMLDivElement;
  private archiveOverlayEl!: HTMLDivElement;
  private characterOverlayEl!: HTMLDivElement;
  private galleryPreviewEl!: HTMLDivElement;
  private pauseOverlayEl!: HTMLDivElement;
  private settingsOverlayEl!: HTMLDivElement;
  private settingsReturnTarget: 'title' | 'pause' | 'archive' = 'title';
  private archiveReturnTarget: 'title' | 'pause' = 'title';
  private readonly abilityLoadout = new AbilityLoadout();
  private confirmReturn: MenuScreen = 'pause';
  private confirmAction: (() => void) | undefined;
  private tools!: WorldToolsUi;
  private toolRoot!: HTMLElement;
  private locationTimer = 0;
  private locationCandidate = '';
  private locationCandidateSince = 0;
  private settingsTab = (() => {
    try { return window.localStorage.getItem('field-zero-settings-tab') || 'graphics'; }
    catch { return 'graphics'; }
  })();
  private readonly previousFocus = new Map<MenuScreen, HTMLElement>();
  private characterReturnTarget: FrontScreen | 'pause' = 'title';


  constructor(
    root: HTMLElement,
    canvasEl: HTMLCanvasElement,
    initialSettings: UserSettings,
    callbacks: HudCallbacks
  ) {
    this.root = root;
    this.canvasEl = canvasEl;
    this.settings = { ...initialSettings };
    this.previewAbility = initialSettings.ability;
    this.callbacks = callbacks;
    this.buildDom();
  }

  private buildDom(): void {
    const hud = document.createElement('div');
    hud.className = 'hud-layer';

    hud.innerHTML = `
      <div class="gameplay-hud hidden" id="gameplay-hud">
        <div id="waypoint-hud" class="waypoint-hud hidden"></div>
        <div id="world-interaction" class="world-interaction hidden" aria-live="polite"></div>
        <div id="placement-hud" class="placement-hud hidden"><strong id="placement-status"></strong><span><kbd>[</kbd> <kbd>]</kbd> Rotate <kbd>Esc</kbd> Cancel</span></div>
        <div class="top-left-bar">
          <div class="tech-pill">
            <span id="hud-glyph"></span>
            <strong id="active-technique">Dismantle</strong>
          </div>
          <span class="view-pill" id="view-pill">3P View (V)</span>
          <span class="switch-hint" id="switch-hint" hidden></span>
        </div>
        <span class="location-label" id="location-label"></span>

        <div class="top-right-bar">
          <span class="key-pill"><kbd>R</kbd> Reset</span>
          <span class="key-pill"><kbd>Esc</kbd> Pause</span>
        </div>

        <div class="focus-vignette" id="focus-vignette"></div>

        <div class="focus-overlay" id="focus-overlay" aria-hidden="true">
          <svg class="focus-svg" id="focus-svg"></svg>
          <div class="focus-instruments">
            <div class="focus-caption"><strong>Focus</strong><span id="focus-timer">5.0 s</span></div>
            <div class="focus-track"><div id="focus-progress"></div></div>
            <div class="focus-queue"><span id="focus-count">0 / 5 cuts</span><span id="focus-slots">
              ${'<i></i>'.repeat(CONFIG.casting.focus.maxGestures)}
            </span><span id="focus-cost">0 energy</span></div>
          </div>
          <div class="focus-command"><strong id="focus-intent">Draw across a target</strong>
</div>
        </div>

        <div class="crosshair" id="crosshair">
          <span class="ch-line ch-h"></span>
          <span class="ch-line ch-v"></span>
          <span class="ch-dot"></span>
        </div>

        <div class="debug-panel" id="debug-panel"></div>
        <div class="tutorial-prompt" id="tutorial-prompt" role="status" hidden></div>

        <div class="swap-readiness" id="swap-readiness" data-state="ready">
          <svg viewBox="0 0 28 28" aria-hidden="true">
            <circle class="swap-readiness-track" cx="14" cy="14" r="11" />
            <circle class="swap-readiness-arc" id="swap-readiness-arc" cx="14" cy="14" r="11" stroke-dasharray="69.115" stroke-dashoffset="0" />
          </svg>
        </div>

        <div class="swap-reticle-hud">
          <div class="swap-reticle-pill hidden" id="swap-reticle-pill"></div>
          <div class="swap-pair-pill hidden" id="swap-pair-pill"></div>
          <div class="swap-reticle-sub hidden" id="swap-reticle-sub"></div>
        </div>

        <div class="teleport-readiness" id="teleport-readiness" data-state="ready">
          <svg viewBox="0 0 28 28" aria-hidden="true">
            <circle class="teleport-readiness-track" cx="14" cy="14" r="11" />
            <circle class="teleport-readiness-arc" id="teleport-readiness-arc" cx="14" cy="14" r="11" stroke-dasharray="69.115" stroke-dashoffset="0" />
          </svg>
        </div>

        <div class="teleport-reticle-hud">
          <div class="teleport-reticle-pill hidden" id="teleport-reticle-pill"></div>
          <div class="teleport-reticle-sub hidden" id="teleport-reticle-sub"></div>
        </div>

        <div class="part2-reticle-hud">
          <div class="part2-reticle-pill hidden" id="part2-reticle-pill"></div>
          <div class="part2-reticle-sub hidden" id="part2-reticle-sub"></div>
        </div>

        <div class="carry-hud" id="carry-hud">
          <div class="carry-prompt hidden" id="carry-prompt"></div>
          <div class="carry-charge-track hidden" id="carry-charge-track">
            <div class="carry-charge-fill" id="carry-charge-fill"></div>
          </div>
        </div>

        <div class="ability-hud-stack">
          <div class="spectral-instrument" id="spectral-instrument" data-state="solid">
            <div class="spectral-state">${abilityGlyph('intangibility')}<strong id="spectral-state">Solid</strong></div>
            <div id="spectral-nav"></div>
            <div id="spectral-notice" role="status"></div>
          </div>
          <div class="part2-instruments" id="part2-instruments">
            <div class="spatial-selector" aria-label="Limitless techniques">
              <span data-technique="blue"><i aria-hidden="true">◎</i> Blue</span>
              <span data-technique="red"><i aria-hidden="true">✧</i> Red</span>
              <span data-technique="purple"><i aria-hidden="true">◈</i> Purple</span>
            </div>
            <div class="part2-status"><span class="part2-indicator"></span><strong id="part2-phase">Ready</strong></div>
            <div class="part2-readout"><strong id="part2-val">0</strong><span id="part2-unit">held</span></div>
            <div class="part2-gauge"><span id="part2-gauge-fill"></span></div>
            <div class="part2-meta-row">
              <span id="part2-meta-left"></span>
              <span id="part2-meta-right"></span>
            </div>
          </div>
          <div class="teleport-instruments" id="teleport-instruments" data-mode="surface" data-cooldown="false">
            <div class="teleport-status"><span class="teleport-indicator"></span><strong id="teleport-phase">Ready</strong></div>
            <div class="teleport-readout"><strong id="teleport-dist">80</strong><span id="teleport-dist-unit">m range</span></div>
            <div class="teleport-gauge"><span id="teleport-gauge-fill"></span></div>
            <div class="teleport-meta-row">
              <span id="teleport-air-meta">Air · 20m</span>
              <span id="teleport-mom-meta">Stabilized</span>
            </div>
          </div>

          <div class="swap-instruments" id="swap-instruments" data-pair="false" data-cooldown="false">
            <div class="swap-status"><span class="swap-indicator"></span><strong id="swap-phase">Ready</strong></div>
            <div class="swap-readout"><strong id="swap-dist">80</strong><span id="swap-dist-unit">m range</span></div>
            <div class="swap-gauge"><span id="swap-gauge-fill"></span></div>
            <div class="swap-meta-row">
              <span id="swap-mom-meta">Keep Own</span>
              <span id="swap-align-meta">Support</span>
            </div>
          </div>

          <div class="speed-instruments" id="speed-instruments" data-perception="off">
            <div class="speed-status"><span class="speed-indicator"></span><strong id="speed-phase">Grounded</strong></div>
            <div class="speed-readout"><strong id="speed-value">0</strong><span>m/s</span></div>
            <div class="speed-gauge"><span id="speed-gauge-fill"></span></div>
            <div class="speed-perception-row">
              <span id="speed-perception-label">World · 100%</span>
              <span id="speed-perception-timer"></span>
            </div>
          </div>

          <div class="flight-instruments" id="flight-instruments" data-phase="grounded">
            <div class="flight-status"><span class="flight-indicator"></span><strong id="flight-phase">Grounded</strong></div>
            <div class="flight-readout"><strong id="flight-speed">0</strong><span>m/s</span></div>
            <div class="flight-readout"><strong id="flight-altitude">0</strong><span>m AGL</span></div>
            <div class="flight-gauge"><span id="flight-gauge-fill"></span></div>
            <span class="flight-boundary" id="flight-boundary" hidden>World boundary</span>
          </div>

          <div class="bottom-left-hints" id="context-hints">
            <div><kbd>RMB</kbd> Select slash &bull; <kbd>Tap Q</kbd> Cast &bull; <kbd>Hold Q</kbd> Focus</div>
            <div><kbd>V</kbd> Camera &bull; <kbd>T</kbd> Drop Block &bull; <kbd>R</kbd> Reset</div>
          </div>
          <div class="bottom-left-hints flight-hints">
            <div><kbd>Q</kbd> Flight &bull; <kbd>Shift</kbd> Boost &bull; <kbd>X</kbd> Brake</div>
            <div><kbd>W / S</kbd> Fly along view &bull; <kbd>A / D</kbd> Strafe</div>
            <div><kbd>Space</kbd> Rise &bull; <kbd>Ctrl / C</kbd> Descend &bull; <kbd>V</kbd> Camera</div>
          </div>
          <div class="bottom-left-hints speed-hints">
            <div><kbd>Shift</kbd> Sprint &bull; <kbd>Ctrl / C</kbd> Brake &bull; <kbd>Q</kbd> Perception &bull; <kbd>Space</kbd> Jump</div>
            <div><kbd>E</kbd> Pick up / Place &bull; <kbd>LMB</kbd> Throw &bull; <kbd>RMB</kbd> Drop &bull; <kbd>Z / X</kbd> or <kbd>Alt+Mouse</kbd> Rotate</div>
          </div>
          <div class="bottom-left-hints teleport-hints">
            <div><kbd>Tap Q</kbd> Quick Blink &bull; <kbd>Hold Q</kbd> Precision Aim &bull; <kbd>Alt</kbd> Air Mode &bull; <kbd>Scroll</kbd> Air Distance</div>
            <div><kbd>G</kbd> Instant Blink &bull; <kbd>E</kbd> Carry / Place &bull; <kbd>LMB</kbd> Throw &bull; <kbd>RMB</kbd> Cancel / Drop &bull; <kbd>Z / X</kbd> Rotate</div>
          </div>
          <div class="bottom-left-hints swap-hints">
            <div><kbd>Tap Q</kbd> Self Swap &bull; <kbd>Hold Q</kbd> Two-Slot Preview &bull; <kbd>X</kbd> Select or swap &bull; <kbd>Z</kbd> Repeat Pair</div>
            <div><kbd>E</kbd> Carry / Place &bull; <kbd>LMB</kbd> Throw &bull; <kbd>RMB</kbd> Cancel / Drop &bull; <kbd>Alt+Mouse</kbd> or <kbd>[ ]</kbd> Rotate</div>
          </div>

          <div class="bottom-left-hints spectral-hints">
            <div><kbd>Q</kbd> Phase / Materialize &bull; <kbd>X</kbd> Selective / Full &bull; <kbd>Shift</kbd> Sprint</div>
            <div><kbd>Space</kbd> Jump / Rise &bull; <kbd>Ctrl</kbd> Descend in Full &bull; <kbd>E</kbd> Carry / Place</div>
          </div>
          <div class="bottom-left-hints part2-hints" id="part2-hints"></div>

          <aside class="ability-cues" aria-label="Equipped ability">
            <div class="action-hud" id="action-hud" hidden>
              <span id="action-label"></span><span id="action-value"></span>
              <div class="action-track" hidden><i></i></div>
            </div>
            <div id="ability-controls" class="ability-controls" aria-label="Ability controls" role="group"></div>
          </aside>
          <div class="clone-roster-strip" id="clone-roster-strip" hidden></div>
          <div class="clone-observe-banner" id="clone-observe-banner" hidden></div>
        </div>
        <div class="clone-network-modal" id="clone-network-modal" role="dialog" aria-modal="true" aria-labelledby="clone-network-title" hidden>
          <div class="clone-network-card">
            <div class="clone-network-top">
              <h2 id="clone-network-title">Clone Network</h2>
              <button type="button" class="clone-btn" id="btn-clone-net-close">Close</button>
            </div>
            <div class="clone-network-global" id="clone-network-global">
              <button type="button" class="clone-btn primary" data-clone-global="manifest-1">Manifest one</button>
              <button type="button" class="clone-btn primary" data-clone-global="manifest-3">Manifest three</button>
              <button type="button" class="clone-btn" data-clone-global="sleep-all">Sleep all</button>
              <button type="button" class="clone-btn" data-clone-global="awaken-all">Wake all</button>
              <button type="button" class="clone-btn" data-clone-global="recall-all">Recall all</button>
              <button type="button" class="clone-btn danger" data-clone-global="rejoin-all">Dismiss all</button>
            </div>
            <div class="clone-network-rows" id="clone-network-rows"></div>
          </div>
        </div>

        <div class="bottom-center-bar">
          <div class="ability-box" id="ability-box">
            <div class="cooldown-sweep" id="cooldown-sweep"></div>
            <span class="ability-key">Q</span>
            <span class="ability-label">DISMANTLE</span>
            <span class="cooldown-text" id="cooldown-text"></span>
          </div>
          <div class="energy-wrap">
            <div class="energy-header">
              <span>Energy</span>
              <span class="energy-num" id="energy-num">100 / 100</span>
            </div>
            <div class="energy-track">
              <div class="energy-fill" id="energy-fill"></div>
              <div class="energy-tick" style="left: 8%"></div>
              <div class="energy-tick" style="left: 18%"></div>
            </div>
          </div>
          <span class="status-pill" id="mute-badge">AUDIO ON</span>
        </div>
      </div>

      ${menuMarkup(this.settings.ability)}
      ${wheelMarkup}
      ${worldToolsMarkup}
      ${foundationMarkup}
      <section class="modal-overlay valley-tool hidden" id="lock-overlay">
        <div class="tool-sheet confirm-sheet"><h2>Click to play</h2><p>Resume to capture the mouse, or use middle-drag to look.</p><button class="primary-btn" id="retry-lock">Resume</button><button class="secondary-btn" id="drag-look-play">Use middle-drag look</button><button class="secondary-btn" id="retry-back">Back</button></div>
      </section>

      <div class="modal-overlay hidden" id="pause-overlay" aria-labelledby="pause-title">
        <div class="modal-card compact pause-card">
          <div class="pause-header">
            <span class="modal-eyebrow">${WORLD_NAME}</span>
            <h2 class="modal-title small" id="pause-title">Paused</h2>
          </div>
          <div class="pause-actions">
            <button type="button" class="primary-btn" id="btn-resume">Resume</button>
            <button type="button" class="secondary-btn" id="btn-gallery">Ability Library</button>
            <button type="button" class="secondary-btn" id="btn-pause-map">Map</button>
            <button type="button" class="secondary-btn" id="btn-pause-sandbox">Sandbox Tools</button>
            <button type="button" class="secondary-btn" id="btn-pause-settings">Settings</button>
            <button type="button" class="secondary-btn" id="btn-pause-character">Character</button>
            <button type="button" class="secondary-btn" id="btn-photo">Photo Mode</button>
            <button type="button" class="secondary-btn pause-exit-btn" id="btn-pause-title">Return to Main Menu</button>
          </div>
        </div>
      </div>

      <div class="modal-overlay hidden" id="settings-overlay" aria-labelledby="settings-title">
        <div class="modal-card settings-card">
          <div class="settings-header">
            <h2 class="modal-title small" id="settings-title">Settings</h2>
            <button type="button" class="secondary-btn settings-back-btn" id="btn-settings-close"><kbd class="fz-key">ESC</kbd> Back</button>
          </div>
          <div class="settings-body">
            <nav class="settings-tabs" role="tablist" aria-label="Settings sections"></nav>
            <div class="settings-main">
              <div class="settings-main-head">
                <h3 id="settings-section-title">Graphics</h3>
              </div>
              <div class="settings-list" id="settings-panel" role="tabpanel" aria-labelledby="settings-section-title">
            <label class="setting-row">
              <span>Look sensitivity</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sens" min="0.8" max="5.0" step="0.1" />
                <span class="setting-val" id="val-sens"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Field of view</span>
              <div class="setting-ctrl">
                <input type="range" id="set-fov" min="58" max="88" step="1" />
                <span class="setting-val" id="val-fov"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Third-person distance</span>
              <div class="setting-ctrl">
                <input type="range" id="set-camdist" min="2.2" max="6.8" step="0.1" />
                <span class="setting-val" id="val-camdist"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Quality preset</span>
              <div class="setting-ctrl">
                <select id="set-quality">
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Render scale</span>
              <div class="setting-ctrl">
                <input type="range" id="set-scale" min="65" max="100" step="5" />
                <span class="setting-val" id="val-scale"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Default view</span>
              <div class="setting-ctrl">
                <select id="set-view">
                  <option value="third">Third-Person</option>
                  <option value="first">First-Person</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Master volume</span>
              <div class="setting-ctrl">
                <input type="range" id="set-vol" min="0" max="100" step="5" />
                <span class="setting-val" id="val-vol"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Mute</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-mute" />
              </div>
            </label>
            <label class="setting-row">
              <span>Reduce motion and effects</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-fx" />
              </div>
            </label>

            <label class="setting-row" data-section="flight">
              <span>Creative flight destruction</span>
              <div class="setting-ctrl">
                <input type="range" id="set-flight-destruction" min="0" max="250" step="5" />
                <span class="setting-val" id="val-flight-destruction"></span>
              </div>
            </label>

            <div class="settings-divider">Super Speed &amp; Interaction</div>
            <label class="setting-row">
              <span>Max Sprint Speed</span>
              <div class="setting-ctrl">
                <input type="range" id="set-ss-max" min="15" max="120" step="5" />
                <span class="setting-val" id="val-ss-max"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Perception World Rate</span>
              <div class="setting-ctrl">
                <input type="range" id="set-ss-scale" min="1" max="50" step="1" />
                <span class="setting-val" id="val-ss-scale"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Perception Walk Speed</span>
              <div class="setting-ctrl">
                <input type="range" id="set-ss-pwalk" min="3" max="15" step="1" />
                <span class="setting-val" id="val-ss-pwalk"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Perception Duration Limit</span>
              <div class="setting-ctrl">
                <input type="range" id="set-ss-dur" min="0" max="30" step="5" />
                <span class="setting-val" id="val-ss-dur"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Speed VFX Style</span>
              <div class="setting-ctrl">
                <select id="set-ss-vfx">
                  <option value="pure">Pure Velocity</option>
                  <option value="afterimages">Afterimages</option>
                  <option value="lightning">Lightning</option>
                  <option value="minimal">Minimal</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Effect Intensity</span>
              <div class="setting-ctrl">
                <input type="range" id="set-ss-intensity" min="20" max="100" step="10" />
                <span class="setting-val" id="val-ss-intensity"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Wall Running</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-ss-wall" />
              </div>
            </label>
            <label class="setting-row">
              <span>Water Running</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-ss-water" />
              </div>
            </label>
            <label class="setting-row">
              <span>High-Speed Destruction</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-ss-destruct" />
              </div>
            </label>
            <label class="setting-row">
              <span>Extended Grab Reach</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-ss-reach" />
              </div>
            </label>

            <div class="settings-divider">Teleportation · Spatial Fold</div>
            <label class="setting-row">
              <span>Blink Range</span>
              <div class="setting-ctrl">
                <input type="range" id="set-tp-range" min="10" max="200" step="5" />
                <span class="setting-val" id="val-tp-range"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Cooldown</span>
              <div class="setting-ctrl">
                <input type="range" id="set-tp-cd" min="0" max="300" step="5" />
                <span class="setting-val" id="val-tp-cd"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Arrival Momentum</span>
              <div class="setting-ctrl">
                <select id="set-tp-mom">
                  <option value="stabilize">Stabilized</option>
                  <option value="preserve">Preserve Velocity</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Air Blink Enabled (Alt)</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-tp-air" />
              </div>
            </label>
            <label class="setting-row">
              <span>Default Air Distance</span>
              <div class="setting-ctrl">
                <input type="range" id="set-tp-airdist" min="4" max="60" step="2" />
                <span class="setting-val" id="val-tp-airdist"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Ledge Assist</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-tp-ledge" />
              </div>
            </label>
            <label class="setting-row">
              <span>Carry objects and linked passengers</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-tp-carry" />
              </div>
            </label>
            <label class="setting-row"><span>Passenger mass limit</span><div class="setting-ctrl">
              <input type="range" id="set-tp-passengerMass" min="50" max="10000" step="50" />
              <span class="setting-val" id="val-tp-passengerMass"></span>
            </div></label>
            <label class="setting-row"><span>Passenger size limit</span><div class="setting-ctrl">
              <input type="range" id="set-tp-passengerDimension" min="2" max="24" step="0.5" />
              <span class="setting-val" id="val-tp-passengerDimension"></span>
            </div></label>
            <label class="setting-row">
              <span>Preview Detail</span>
              <div class="setting-ctrl">
                <select id="set-tp-preview">
                  <option value="full">Full Silhouette</option>
                  <option value="minimal">Minimal Ring</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Spatial Fold Intensity</span>
              <div class="setting-ctrl">
                <input type="range" id="set-tp-intensity" min="20" max="100" step="10" />
                <span class="setting-val" id="val-tp-intensity"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Reduced Flashes</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-tp-flashes" />
              </div>
            </label>

            <div class="settings-divider">Position Swap · Spatial Exchange</div>
            <label class="setting-row">
              <span>Swap Range</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-range" min="10" max="200" step="5" />
                <span class="setting-val" id="val-sw-range"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Remote Pair Span</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-span" min="20" max="300" step="5" />
                <span class="setting-val" id="val-sw-span"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Cooldown</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-cd" min="0" max="300" step="5" />
                <span class="setting-val" id="val-sw-cd"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Momentum Policy</span>
              <div class="setting-ctrl">
                <select id="set-sw-mom">
                  <option value="own">Keep Own</option>
                  <option value="exchange">Exchange Linear</option>
                  <option value="stabilize">Stabilize Both</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Slot Alignment</span>
              <div class="setting-ctrl">
                <select id="set-sw-align">
                  <option value="supported">Support-Aware</option>
                  <option value="strict">Strict Center</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Target Assist</span>
              <div class="setting-ctrl">
                <select id="set-sw-assist">
                  <option value="standard">Standard (3.2°)</option>
                  <option value="narrow">Narrow (1.8°)</option>
                  <option value="off">Off</option>
                </select>
              </div>
            </label>
            <label class="setting-row">
              <span>Max Body Mass</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-mass" min="10" max="10000" step="10" />
                <span class="setting-val" id="val-sw-mass"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Max Dimension</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-dim" min="1.0" max="24.0" step="0.2" />
                <span class="setting-val" id="val-sw-dim"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Spatial Effect Intensity</span>
              <div class="setting-ctrl">
                <input type="range" id="set-sw-intensity" min="0" max="100" step="5" />
                <span class="setting-val" id="val-sw-intensity"></span>
              </div>
            </label>
            <label class="setting-row">
              <span>Reduced Flashes</span>
              <div class="setting-ctrl">
                <input type="checkbox" id="set-sw-flashes" />
              </div>
            </label>
            <div class="settings-divider">Intangibility · Spectral Phase</div>
            <label class="setting-row">
              <span>Rematerialization</span>
              <div class="setting-ctrl">
                <select id="set-phase-policy">
                  <option value="unrestricted">Unrestricted</option>
                  <option value="safe">Safe</option>
                  <option value="eject">Ejection</option>
                </select>
              </div>
            </label>
            <p class="phase-settings-help">Unrestricted lets you materialize inside matter. Safe keeps you phased when obstructed. Ejection searches for a nearby clear exit. Press Q to escape or R to reset.</p>
            ${phaseRanges.map(({ key, label, min, max }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-phase-${key}" min="${min}" max="${max}" step="1" />
                <span class="setting-val" id="val-phase-${key}"></span>
              </div></label>`).join('')}
            ${phaseToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-phase-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-phase-defaults">RESTORE PHASE DEFAULTS</button>

            <div class="settings-divider">Telekinesis · Psychokinesis</div>
            ${tkRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-tk-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-tk-${key}"></span>
              </div></label>`).join('')}
            ${tkToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-tk-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-tk-defaults">RESTORE TELEKINESIS</button>

            <div class="settings-divider">Fire Bending · Combustion</div>
            ${fireRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-fire-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-fire-${key}"></span>
              </div></label>`).join('')}
            ${fireToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-fire-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-fire-defaults">RESTORE FIRE</button>

            <div class="settings-divider">Air Bending · Flow &amp; Pressure</div>
            ${airRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-air-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-air-${key}"></span>
              </div></label>`).join('')}
            ${airToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-air-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-air-defaults">RESTORE AIR</button>

            <div class="settings-divider">Earth Bending · Stone &amp; Terrain</div>
            ${earthRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-earth-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-earth-${key}"></span>
              </div></label>`).join('')}
            ${earthToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-earth-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-earth-defaults">RESTORE EARTH</button>

            <div class="settings-divider">Water Bending · Flow &amp; Ice</div>
            ${waterRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-water-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-water-${key}"></span>
              </div></label>`).join('')}
            ${waterToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-water-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-water-defaults">RESTORE WATER</button>

            <div class="settings-divider">Portals · Linked Spatial Apertures</div>
            <label class="setting-row"><span>Exit momentum</span><div class="setting-ctrl">
              <select id="set-portals-momentumMode"><option value="fling">Real Fling</option><option value="stabilize">Stabilized</option></select>
            </div></label>
            <label class="setting-row"><span>Portal view resolution</span><div class="setting-ctrl">
              <select id="set-portals-portalResolution"><option value="auto">Auto (Quality)</option><option value="512">512 px</option><option value="768">768 px</option><option value="1024">1024 px</option></select>
            </div></label>
            ${portalsRanges.map(({ key, label, min, max, step }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="range" id="set-portals-${key}" min="${min}" max="${max}" step="${step}" />
                <span class="setting-val" id="val-portals-${key}"></span>
              </div></label>`).join('')}
            ${portalsToggles.map(({ key, label }) => `
              <label class="setting-row"><span>${label}</span><div class="setting-ctrl">
                <input type="checkbox" id="set-portals-${key}" />
              </div></label>`).join('')}
            <button type="button" class="secondary-btn" id="btn-portals-defaults">RESTORE PORTALS</button>
          <div class="settings-divider" data-section="size">Size Manipulation · Spatial Scaling</div>
          ${sizeRanges.map((s) => `
            <label class="setting-row" data-section="size"><span>${s.label}</span><div class="setting-ctrl">
              <input type="range" id="set-size-${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" />
              <span class="setting-val" id="val-size-${s.key}"></span>
            </div></label>`).join('')}
          <label class="setting-row" data-section="size"><span>Mass Scaling Policy</span><div class="setting-ctrl">
            <select id="set-size-massPolicy">
              <option value="density">Constant Density (Mass ∝ Scale³)</option>
              <option value="fixed">Fixed Mass (Keep Original kg)</option>
            </select>
          </div></label>
          <label class="setting-row" data-section="size"><span>Velocity on Size Change</span><div class="setting-ctrl">
            <select id="set-size-momentumPolicy">
              <option value="preserve">Preserve Velocity</option>
              <option value="momentum">Conservation of Momentum (p = m·v)</option>
            </select>
          </div></label>
          <label class="setting-row" data-section="size"><span>Scaled Player Carry Limit</span><div class="setting-ctrl">
            <select id="set-size-carryScalePolicy">
              <option value="scaled">Scale Reach &amp; Lift With Self Size</option>
              <option value="fixed">Fixed Baseline Carry Strength</option>
            </select>
          </div></label>
          ${sizeToggles.map((t) => `
            <label class="setting-row" data-section="size"><span>${t.label}</span><div class="setting-ctrl">
              <input type="checkbox" id="set-size-${t.key}" />
            </div></label>`).join('')}
          <button type="button" class="secondary-btn" data-section="size" id="btn-size-defaults">RESTORE SIZE</button>
          <div class="settings-divider" data-section="lightning">Lightning Manipulation · Conductive Arcs</div>
          ${lightningRanges.map(({ key, label, min, max, step }) => `
            <label class="setting-row" data-section="lightning"><span>${label}</span><div class="setting-ctrl">
              <input type="range" id="set-lightning-${key}" min="${min}" max="${max}" step="${step}" />
              <span class="setting-val" id="val-lightning-${key}"></span>
            </div></label>`).join('')}
          ${lightningToggles.map(({ key, label }) => `
            <label class="setting-row" data-section="lightning"><span>${label}</span><div class="setting-ctrl">
              <input type="checkbox" id="set-lightning-${key}" />
            </div></label>`).join('')}
          <button type="button" class="secondary-btn" data-section="lightning" id="btn-lightning-defaults">RESTORE LIGHTNING</button>
          <div class="settings-divider" data-section="explosion">Explosion Manipulation · Pressure &amp; Charges</div>
          ${explosionRanges.map(({ key, label, min, max, step }) => `
            <label class="setting-row" data-section="explosion"><span>${label}</span><div class="setting-ctrl">
              <input type="range" id="set-explosion-${key}" min="${min}" max="${max}" step="${step}" />
              <span class="setting-val" id="val-explosion-${key}"></span>
            </div></label>`).join('')}
          ${explosionToggles.map(({ key, label }) => `
            <label class="setting-row" data-section="explosion"><span>${label}</span><div class="setting-ctrl">
              <input type="checkbox" id="set-explosion-${key}" />
            </div></label>`).join('')}
          <button type="button" class="secondary-btn" data-section="explosion" id="btn-explosion-defaults">RESTORE EXPLOSION</button>
          <div class="settings-divider" data-section="limitless">Limitless</div>
          ${LIMITLESS_RANGES.map(({ key, label, min, max, step }) => `
            <label class="setting-row" data-section="limitless"><span>${label}</span><div class="setting-ctrl">
              <input type="range" id="set-limitless-${key}" min="${min}" max="${max}" step="${step}" />
              <span class="setting-val" id="val-limitless-${key}"></span>
            </div></label>`).join('')}
          ${LIMITLESS_TOGGLES.map(({ key, label }) => `
            <label class="setting-row" data-section="limitless"><span>${label}</span><div class="setting-ctrl">
              <input type="checkbox" id="set-limitless-${key}" />
            </div></label>`).join('')}
          <label class="setting-row" data-section="limitless"><span>Purple material handling</span>
            <select id="set-limitless-purpleMode"><option value="carve">Carve with chipped debris</option>
              <option value="erase">Erase core · repairable</option><option value="fragment">Fragment core</option></select>
          </label>
          <button type="button" class="secondary-btn" data-section="limitless" id="btn-limitless-extreme">EXTREME PRESET</button>
          <div class="settings-divider" data-section="clones">Shadow Clones · Consciousness Network</div>
          ${cloneRanges.map(({ key, label, min, max, step }) => `
            <label class="setting-row" data-section="clones"><span>${label}</span><div class="setting-ctrl">
              <input type="range" id="set-clones-${key}" min="${min}" max="${max}" step="${step}" />
              <span class="setting-val" id="val-clones-${key}"></span>
            </div></label>`).join('')}
          <label class="setting-row" data-section="clones"><span>Previous body release policy</span>
            <select id="set-clones-defaultReleaseBehavior">
              <option value="idle">Remain idle</option>
              <option value="dormant">Enter dormancy</option>
              <option value="follow">Follow new active body</option>
              <option value="hold">Hold position</option>
            </select>
          </label>
          ${cloneToggles.map(({ key, label }) => `
            <label class="setting-row" data-section="clones"><span>${label}</span><div class="setting-ctrl">
              <input type="checkbox" id="set-clones-${key}" />
            </div></label>`).join('')}
          <button type="button" class="secondary-btn" data-section="clones" id="btn-clones-defaults">RESTORE SHADOW CLONES</button>
          ${restorationModes.map((mode) => {
            const group = restorationSettings[mode];
            return `
              <div class="settings-divider" data-section="${mode}">${group.title}</div>
              ${group.sliders.map(([key, label, min, max]) => `
                <label class="setting-row" data-section="${mode}"><span>${label}</span><div class="setting-ctrl">
                  <input type="range" id="set-${mode}-${key}" min="${min}" max="${max}" step="${key === 'fieldInterval' ? .05 : 1}" />
                  <span class="setting-val" id="val-${mode}-${key}"></span>
                </div></label>`).join('')}
              ${group.toggles.map(([key, label]) => `
                <label class="setting-row" data-section="${mode}"><span>${label}</span><div class="setting-ctrl">
                  <input type="checkbox" id="set-${mode}-${key}" />
                </div></label>`).join('')}`;
          }).join('')}
          </div>
          <div class="settings-actions">
            <button type="button" class="secondary-btn" id="btn-ss-defaults">RESTORE SPEED</button>
            <button type="button" class="secondary-btn" id="btn-tp-defaults">RESTORE TELEPORT</button>
            <button type="button" class="secondary-btn" id="btn-sw-defaults">RESTORE SWAP</button>
            <button type="button" class="secondary-btn" id="settings-reset-tab">Reset section defaults</button>
            <button type="button" class="secondary-btn" id="settings-reset-all">Reset all settings</button>
            <button type="button" class="primary-btn" id="btn-settings-done">Done</button>
          </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.root.appendChild(hud);
    this.toolRoot = hud;
    this.tools = new WorldToolsUi(hud, this.settings.world, (world, clockEdited) => {
      this.settings.world = world;
      this.syncSettingsInputs();
      this.syncSettingsValuesDisplay(this.toolRoot);
      this.callbacks.onSettingsChanged({ ...this.settings });
      if (clockEdited) this.callbacks.setWorldTime(world.timeMinutes);
    }, this.callbacks.onPlace, (setup) => this.confirm('Replace world setup?',
      LEGACY_VALLEY
        ? 'This restores the valley, clears spawned objects and returns you to Suncrest Meadow.'
        : 'This restores Breakwater District, clears spawned objects, and returns you to the Test Yard.',
      'Apply setup', () => this.callbacks.onSetup(setup)), this.callbacks.onReturnToSpawn);
    hud.querySelectorAll('[data-tool-back]').forEach((b) => b.addEventListener('click', () => this.back()));
    hud.querySelector('#btn-pause-sandbox')!.addEventListener('click', () => this.showMenu('sandbox'));
    hud.querySelector('#btn-sandbox-foundation')!.addEventListener('click', () => this.showMenu('foundation'));
    hud.querySelector('#btn-clear-local')!.addEventListener('click', () => this.confirm('Clear nearby sandbox props?',
      'Removes placed objects within 24 m and collects their fragments. Time can rewind this action while it remains in history.',
      'Clear nearby props', this.callbacks.onClearLocalProps));
    hud.querySelector('#btn-sandbox-npcs')!.addEventListener('click', () => {
      this.callbacks.onNpcAction?.({ type: 'refresh' });
      this.showMenu('npcs');
    });
    for (const [btnId, type] of [
      ['#npc-spawn-op', 'spawn-op'],
      ['#npc-spawn-surv', 'spawn-surv'],
      ['#npc-spawn-trio', 'spawn-trio'],
      ['#npc-spawn-hostile', 'spawn-hostile'],
      ['#npc-spawn-target', 'spawn-target'],
      ['#npc-populate', 'populate'],
      ['#npc-cmd-wander', 'cmd-wander'],
      ['#npc-cmd-follow', 'cmd-follow'],
      ['#npc-cmd-stand', 'cmd-stand'],
      ['#npc-cmd-waypoint', 'cmd-waypoint'],
      ['#npc-cmd-flee', 'cmd-flee'],
      ['#npc-revive-all', 'revive-all'],
      ['#npc-dismiss-all', 'dismiss-all'],
    ] as const) {
      hud.querySelector(btnId)!.addEventListener('click', () => this.callbacks.onNpcAction?.({ type }));
    }
    const npcReactEl = hud.querySelector<HTMLInputElement>('#npc-reactive')!;
    npcReactEl.addEventListener('change', () => this.callbacks.onNpcAction?.({ type: 'reactive', value: npcReactEl.checked }));
    for (const type of ['invulnerable', 'aggression'] as const) {
      const input = hud.querySelector<HTMLInputElement>('#npc-' + type)!;
      input.addEventListener('change', () => this.callbacks.onNpcAction?.({ type, value: input.checked }));
    }
    const durability = hud.querySelector<HTMLSelectElement>('#npc-durability')!;
    durability.addEventListener('change', () => this.callbacks.onNpcAction?.({ type: 'durability', value: Number(durability.value) }));
    const npcCapEl = hud.querySelector<HTMLInputElement>('#npc-cap')!;
    npcCapEl.addEventListener('input', () => {
      hud.querySelector('#npc-val-cap')!.textContent = npcCapEl.value;
      this.callbacks.onNpcAction?.({ type: 'cap', value: Number(npcCapEl.value) });
    });
    hud.querySelector('#btn-world')!.addEventListener('click', () => {
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      this.showMenu('world');
    });
    hud.querySelector('#btn-map')!.addEventListener('click', () => this.openMap('sandbox'));
    hud.querySelector('#btn-pause-map')!.addEventListener('click', () => this.openMap('pause'));
    hud.querySelector('#btn-spawn')!.addEventListener('click', () => this.showMenu('spawn'));
    hud.querySelector('#btn-photo')!.addEventListener('click', () => { this.showMenu('photo'); this.callbacks.onPhoto(true); });
    hud.querySelector('#photo-back')!.addEventListener('click', () => this.back());
    hud.querySelector('#photo-capture')!.addEventListener('click', this.callbacks.onPhotoCapture);
    const gridToggle = hud.querySelector<HTMLButtonElement>('#photo-toggle-grid')!;
    gridToggle.addEventListener('click', () => {
      gridToggle.setAttribute('aria-pressed', String(gridToggle.getAttribute('aria-pressed') !== 'true'));
      hud.querySelector<HTMLElement>('#photo-grid')!.hidden = gridToggle.getAttribute('aria-pressed') !== 'true';
    });
    hud.querySelector('#retry-lock')!.addEventListener('click', this.callbacks.onResume);
    hud.querySelector('#retry-back')!.addEventListener('click', () => this.back());
    hud.querySelector('#confirm-action')!.addEventListener('click', () => this.confirmAction?.());

    this.gameplayHudEl = hud.querySelector('#gameplay-hud')!;
    this.focusVignetteEl = hud.querySelector('#focus-vignette')!;
    this.focusOverlayEl = hud.querySelector('#focus-overlay')!;
    this.focusSvg = hud.querySelector('#focus-svg')!;
    this.focusProgress = hud.querySelector('#focus-progress')!;
    this.focusTimerText = hud.querySelector('#focus-timer')!;
    this.focusCountText = hud.querySelector('#focus-count')!;
    this.focusCostText = hud.querySelector('#focus-cost')!;
    this.focusIntent = hud.querySelector('#focus-intent')!;
    this.focusSlots = hud.querySelector('#focus-slots')!;
    this.locationText = hud.querySelector('#location-label')!;
    this.crosshairEl = hud.querySelector('#crosshair')!;
    this.notices = new PlayNotices(hud.querySelector<HTMLElement>('#session-notice')!,
      hud.querySelector<HTMLElement>('#session-announcement')!);
    this.switchHint = hud.querySelector('#switch-hint')!;
    this.actionHud = hud.querySelector('#action-hud')!;
    this.abilityControlsEl = hud.querySelector('#ability-controls')!;
    this.actionLabel = hud.querySelector('#action-label')!;
    this.actionValue = hud.querySelector('#action-value')!;
    this.actionTrack = this.actionHud.querySelector('.action-track')!;
    this.actionFill = this.actionTrack.querySelector('i')!;
    this.tutorialPrompt = hud.querySelector('#tutorial-prompt')!;
    try {
      const seen = window.localStorage.getItem('field-zero-seen-hints')?.split(',') ?? [];
      for (const entry of ABILITY_CATALOG) {
        if (entry.available && seen.includes(entry.id)) this.seenHints.add(entry.id as ActiveAbility);
      }
    } catch { /* preferences can be unavailable */ }
    this.viewPillEl = hud.querySelector('#view-pill')!;
    this.energyFillEl = hud.querySelector('#energy-fill')!;
    this.energyNumEl = hud.querySelector('#energy-num')!;
    this.abilityBadgeEl = hud.querySelector('#ability-box')!;
    this.cooldownSweepEl = hud.querySelector('#cooldown-sweep')!;
    this.cooldownTextEl = hud.querySelector('#cooldown-text')!;
    this.muteBadgeEl = hud.querySelector('#mute-badge')!;
    this.debugEl = hud.querySelector('#debug-panel')!;

    this.startOverlayEl = hud.querySelector('#start-overlay')!;
    this.archiveOverlayEl = hud.querySelector('#archive-overlay')!;
    this.characterOverlayEl = hud.querySelector('#character-overlay')!;
    this.galleryPreviewEl = hud.querySelector('#gallery-preview')!;
    this.pauseOverlayEl = hud.querySelector('#pause-overlay')!;
    this.settingsOverlayEl = hud.querySelector('#settings-overlay')!;

    const cards = Array.from(hud.querySelectorAll<HTMLButtonElement>('.archive-entry'));
    this.enterButton = hud.querySelector('#btn-enter')!;
    this.techniqueName = hud.querySelector('#active-technique')!;
    this.flightPanel = hud.querySelector('#flight-instruments')!;
    this.flightPhase = hud.querySelector('#flight-phase')!;
    this.flightSpeed = hud.querySelector('#flight-speed')!;
    this.flightAltitude = hud.querySelector('#flight-altitude')!;
    this.flightBoundary = hud.querySelector('#flight-boundary')!;
    this.flightGauge = hud.querySelector('#flight-gauge-fill')!;
    this.speedPanel = hud.querySelector('#speed-instruments')!;
    this.speedPhaseEl = hud.querySelector('#speed-phase')!;
    this.speedValueEl = hud.querySelector('#speed-value')!;
    this.speedGaugeEl = hud.querySelector('#speed-gauge-fill')!;
    this.speedPerceptionEl = hud.querySelector('#speed-perception-label')!;
    this.speedTimerEl = hud.querySelector('#speed-perception-timer')!;
    this.carryPromptEl = hud.querySelector('#carry-prompt')!;
    this.carryChargeTrackEl = hud.querySelector('#carry-charge-track')!;
    this.carryChargeFillEl = hud.querySelector('#carry-charge-fill')!;
    this.teleportPanel = hud.querySelector('#teleport-instruments')!;
    this.teleportPhaseEl = hud.querySelector('#teleport-phase')!;
    this.teleportDistEl = hud.querySelector('#teleport-dist')!;
    this.teleportDistUnitEl = hud.querySelector('#teleport-dist-unit')!;
    this.teleportGaugeEl = hud.querySelector('#teleport-gauge-fill')!;
    this.teleportAirMetaEl = hud.querySelector('#teleport-air-meta')!;
    this.teleportMomMetaEl = hud.querySelector('#teleport-mom-meta')!;
    this.teleportReadinessEl = hud.querySelector('#teleport-readiness')!;
    this.teleportReadinessArcEl = hud.querySelector('#teleport-readiness-arc')!;
    this.teleportReticlePillEl = hud.querySelector('#teleport-reticle-pill')!;
    this.teleportReticleSubEl = hud.querySelector('#teleport-reticle-sub')!;
    this.spectralInstrument = hud.querySelector('#spectral-instrument')!;
    this.spectralState = hud.querySelector('#spectral-state')!;
    this.spectralNav = hud.querySelector('#spectral-nav')!;
    this.spectralNotice = hud.querySelector('#spectral-notice')!;
    this.swapPanel = hud.querySelector('#swap-instruments')!;
    this.swapPhaseEl = hud.querySelector('#swap-phase')!;
    this.swapDistEl = hud.querySelector('#swap-dist')!;
    this.swapDistUnitEl = hud.querySelector('#swap-dist-unit')!;
    this.swapGaugeEl = hud.querySelector('#swap-gauge-fill')!;
    this.swapMomMetaEl = hud.querySelector('#swap-mom-meta')!;
    this.swapAlignMetaEl = hud.querySelector('#swap-align-meta')!;
    this.swapReadinessEl = hud.querySelector('#swap-readiness')!;
    this.swapReadinessArcEl = hud.querySelector('#swap-readiness-arc')!;
    this.swapReticlePillEl = hud.querySelector('#swap-reticle-pill')!;
    this.swapPairPillEl = hud.querySelector('#swap-pair-pill')!;
    this.swapReticleSubEl = hud.querySelector('#swap-reticle-sub')!;
    this.part2Panel = hud.querySelector('#part2-instruments')!;
    this.part2PhaseEl = hud.querySelector('#part2-phase')!;
    this.part2ReadoutValEl = hud.querySelector('#part2-val')!;
    this.part2ReadoutUnitEl = hud.querySelector('#part2-unit')!;
    this.part2GaugeEl = hud.querySelector('#part2-gauge-fill')!;
    this.part2MetaLeftEl = hud.querySelector('#part2-meta-left')!;
    this.part2MetaRightEl = hud.querySelector('#part2-meta-right')!;
    this.part2ReticlePillEl = hud.querySelector('#part2-reticle-pill')!;
    this.part2ReticleSubEl = hud.querySelector('#part2-reticle-sub')!;
    this.part2HintsEl = hud.querySelector('#part2-hints')!;
    this.cloneRosterEl = hud.querySelector('#clone-roster-strip')!;
    this.cloneObserveBannerEl = hud.querySelector('#clone-observe-banner')!;
    this.cloneNetworkModalEl = hud.querySelector('#clone-network-modal')!;
    hud.querySelector('#btn-clone-net-close')!.addEventListener('click', () => {
      this.closeCloneNetwork();
      this.callbacks.onCloneAction?.({ type: 'close-network' });
    });
    hud.querySelector('#clone-network-global')!.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-clone-global]');
      if (!btn) return;
      const g = btn.dataset.cloneGlobal;
      if (g === 'manifest-1') this.callbacks.onCloneAction?.({ type: 'manifest', count: 1 });
      else if (g === 'manifest-3') this.callbacks.onCloneAction?.({ type: 'manifest', count: 3 });
      else if (g === 'sleep-all') this.callbacks.onCloneAction?.({ type: 'sleep-all' });
      else if (g === 'awaken-all') this.callbacks.onCloneAction?.({ type: 'awaken-all' });
      else if (g === 'recall-all') this.callbacks.onCloneAction?.({ type: 'recall-all' });
      else if (g === 'rejoin-all') this.callbacks.onCloneAction?.({ type: 'rejoin-all' });
    });
    hud.querySelector('#clone-network-rows')!.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-clone-act]');
      if (!btn) return;
      const id = Number(btn.dataset.cloneId);
      const act = btn.dataset.cloneAct;
      if (act === 'inhabit') this.callbacks.onCloneAction?.({ type: 'inhabit', id });
      else if (act === 'exchange') this.callbacks.onCloneAction?.({ type: 'exchange', id });
      else if (act === 'observe') this.callbacks.onCloneAction?.({ type: 'observe', id });
      else if (act === 'sleep') this.callbacks.onCloneAction?.({ type: 'sleep', id });
      else if (act === 'awaken') this.callbacks.onCloneAction?.({ type: 'awaken', id });
      else if (act === 'sync') this.callbacks.onCloneAction?.({ type: 'sync', id });
      else if (act === 'recall') this.callbacks.onCloneAction?.({ type: 'recall', id });
      else if (act === 'reserve') this.callbacks.onCloneAction?.({ type: 'reserve', id });
      else if (act === 'rejoin') this.callbacks.onCloneAction?.({ type: 'rejoin', id });
      else if (act === 'select') this.callbacks.onCloneAction?.({ type: 'select', id });
    });
    hud.querySelector('#clone-network-rows')!.addEventListener('change', (ev) => {
      const sel = (ev.target as HTMLElement).closest<HTMLSelectElement>('[data-clone-intent]');
      if (!sel) return;
      const id = Number(sel.dataset.cloneId);
      this.callbacks.onCloneAction?.({ type: 'intent', id, intent: sel.value as CloneIntent });
    });
    cards.forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.abilityId;
        const entry = ABILITY_CATALOG.find((a) => a.id === id);
        if (!entry) return;
        cards.forEach((c) => {
          c.classList.toggle('selected', c === btn);
          c.setAttribute('aria-pressed', String(c === btn));
        });
        this.previewAbility = entry.id;
        if (entry.available && this.archiveReturnTarget === 'title') {
          this.settings.ability = entry.id as ActiveAbility;
          this.callbacks.onSettingsChanged({ ...this.settings });
          this.updateLoadout();
        }
        this.renderAbilityPreview(entry);
      });
    });
    this.renderAbilityPreview(ABILITY_CATALOG.find((entry) => entry.id === this.previewAbility)!);
    hud.querySelector('#ability-search')!.addEventListener('input', () => this.filterAbilities());
    hud.querySelector('#ability-filter')!.addEventListener('change', () => this.filterAbilities());
    hud.querySelector('#ability-favorite')!.addEventListener('click', () => {
      const entry = ABILITY_CATALOG.find((candidate) => candidate.id === this.previewAbility);
      if (!entry?.available) return;
      this.abilityLoadout.favorite(entry.id as ActiveAbility);
      this.updateArchiveLoadout(entry);
      this.filterAbilities();
    });
    hud.querySelector<HTMLSelectElement>('#ability-slot')!.addEventListener('change', ({ currentTarget }) => {
      const value = (currentTarget as HTMLSelectElement).value;
      const current = this.abilityLoadout.slots.indexOf(this.previewAbility as ActiveAbility);
      if (value === 'none' && current >= 0) this.abilityLoadout.assign(current, null);
      else if (value !== 'none') this.abilityLoadout.assign(Number(value), this.previewAbility as ActiveAbility);
      const entry = ABILITY_CATALOG.find((candidate) => candidate.id === this.previewAbility)!;
      this.updateArchiveLoadout(entry);
    });
    hud.querySelector('#wheel-items')!.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('[data-quick-slot]');
      if (button) this.useQuickSlot(Number(button.dataset.quickSlot));
    });
    hud.querySelector('#wheel-cancel')!.addEventListener('click', this.callbacks.onResume);
    hud.querySelector('#wheel-library')!.addEventListener('click', () => {
      this.archiveReturnTarget = 'pause';
      this.showMenu('archive');
      this.renderAbilityPreview(ABILITY_CATALOG.find((entry) => entry.id === this.previewAbility)!);
    });

    this.enterButton.addEventListener('click', () => {
      const entry = ABILITY_CATALOG.find((candidate) => candidate.id === this.previewAbility);
      if (entry?.available) this.callbacks.onEnterValley(entry.id as ActiveAbility);
    });
    hud.querySelector('#btn-title-enter')!.addEventListener('click', () => this.callbacks.onEnterValley(this.settings.ability));
    hud.querySelector('#btn-title-archive')!.addEventListener('click', () => {
      this.archiveReturnTarget = 'title';
      this.showMenu('archive');
      this.renderAbilityPreview(ABILITY_CATALOG.find((entry) => entry.id === this.previewAbility)!);
    });
    hud.querySelector('#btn-archive-back')!.addEventListener('click', () => this.back());
    hud.querySelector('#btn-archive-settings')!.addEventListener('click', () => {
      this.openSettings('archive');
      this.setSettingsTab(this.previewAbility);
    });
    hud.querySelector('#btn-resume')!.addEventListener('click', () => this.callbacks.onResume());
    hud.querySelector('#drag-look-play')!.addEventListener('click', this.callbacks.onPlayWithoutCapture);
    hud.querySelector('#btn-reset')!.addEventListener('click', () => this.confirmWorldReset());
    hud.querySelector('#btn-return-spawn')!.addEventListener('click', () => this.callbacks.onReturnToSpawn());
    hud.querySelector('#btn-gallery')!.addEventListener('click', () => {
      this.archiveReturnTarget = 'pause';
      this.showMenu('archive');
      this.renderAbilityPreview(ABILITY_CATALOG.find((entry) => entry.id === this.previewAbility)!);
    });
    hud.querySelector('#btn-pause-title')!.addEventListener('click', () => this.callbacks.onExitToMenu('title'));

    for (const target of ['title', 'pause'] as const) {
      hud.querySelector(`#btn-${target}-character`)!.addEventListener('click', () => {
        this.characterReturnTarget = target;
        this.showMenu('character');
      });
    }
    for (const id of ['btn-character-back', 'btn-character-done']) {
      hud.querySelector(`#${id}`)!.addEventListener('click', () => this.showMenu(this.characterReturnTarget));
    }
    hud.querySelectorAll<HTMLButtonElement>('[data-character]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.character as CharacterId;
        if (this.settings.character === id) return;
        this.settings.character = id;
        this.callbacks.onSettingsChanged({ ...this.settings });
        this.updateLoadout();
      });
    });
    this.wireCharacterPreview(hud);

    hud.querySelector('#btn-start-settings')!.addEventListener('click', () => this.openSettings('title'));
    hud.querySelector('#btn-pause-settings')!.addEventListener('click', () => this.openSettings('pause'));
    hud.querySelector('#btn-settings-done')!.addEventListener('click', () => this.closeSettings());
    hud.querySelector('#btn-settings-close')!.addEventListener('click', () => this.closeSettings());

    this.buildSettingsTabs(hud);
    this.wireSettingsInputs(hud);
    document.addEventListener('visibilitychange', () => this.syncPreviewLoop());
    this.reducedMotionQuery.addEventListener('change', () => this.syncPreviewLoop());
    hud.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      if (button && !button.disabled) this.callbacks.onInterfaceActivate(button.classList.contains('primary-btn'));
    });
    hud.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || (!this.cloneNetworkOpen && (this.menuScreen === 'none' || this.menuScreen === 'photo'))) return;
      const panel = this.cloneNetworkOpen ? this.cloneNetworkModalEl : hud.querySelector('.modal-overlay:not(.hidden)');
      if (!panel) return;
      const choices = Array.from(panel.querySelectorAll<HTMLElement>('a[href], button, input, select, summary, [tabindex="0"]'))
        .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0);
      const first = choices[0], last = choices.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    });
    this.syncSettingsInputs();
    this.updateLoadout();
    this.setMuteDisplay(this.settings.muted);
    this.applyInterfaceSettings();
    this.debugVisible = this.debugShortcut || this.settings.hudMode === 'developer';
    this.debugEl.style.display = this.debugVisible ? 'block' : 'none';
  }

  private updateLoadout(): void {
    const mode = ABILITY_CATALOG.find((entry) => entry.id === this.settings.ability)!.name;
    this.root.querySelector('#title-loadout')!.textContent = `${CHARACTERS[this.settings.character].name} · ${mode}`;
    this.root.querySelectorAll<HTMLButtonElement>('[data-character]').forEach((button) => {
      button.setAttribute('aria-pressed', String(this.settings.character === button.dataset.character));
    });
  }

  private applyInterfaceSettings(): void {
    this.toolRoot.dataset.hudMode = this.settings.hudMode;
    this.toolRoot.classList.toggle('high-contrast', this.settings.highContrast);
    this.toolRoot.classList.toggle('reduce-motion', this.settings.reducedMotion || this.settings.reducedEffects);
    this.toolRoot.dataset.hints = String(this.settings.hints);
    this.debugVisible = this.debugShortcut || this.settings.hudMode === 'developer';
    this.debugEl.style.display = this.debugVisible ? 'block' : 'none';
    this.toolRoot.style.setProperty('--ui-zoom', String(this.settings.uiScale / 100));
  }

  private buildSettingsTabs(hud: HTMLElement): void {
    const list = hud.querySelector('.settings-list')!;
    list.insertAdjacentHTML('beforeend', `
      <div data-section="controls" class="control-reference">
        <div class="controls-card">
          <h3>Shared keys</h3>
          ${([
            ['activate', 'Primary ability'], ['interact', 'Interact'], ['view', 'Switch perspective'],
          ] as const).map(([id, label]) => `<label class="setting-row"><span>${label}</span>
            <div class="setting-ctrl"><select data-rebind="${id}">
              ${[controlDefaults[id], ...alternateControlKeys].map((key) =>
                `<option value="${key}">${controlKeyLabel(key)}</option>`).join('')}
            </select></div>
          </label>`).join('')}
        </div>
        <div class="controls-card">
          <h3>Movement &amp; Camera</h3>
          <div class="controls-grid">
            <div><kbd class="fz-key">WASD</kbd><span>Move / Steer</span></div>
            <div><kbd class="fz-key">Space</kbd><span>Jump / Ascend</span></div>
            <div><kbd class="fz-key">Shift</kbd><span>Sprint / Boost</span></div>
            <div><kbd class="fz-key">Ctrl</kbd> <kbd class="fz-key">C</kbd><span>Brake / Descend</span></div>
            <div><kbd class="fz-key" data-bind="view">V</kbd><span>Switch perspective</span></div>
            <div><kbd class="fz-key" data-bind="interact">E</kbd><span>Interact / Pick up / Place</span></div>
          </div>
          <h3>Interface &amp; Sandbox</h3>
          <div class="controls-grid">
            <div><kbd class="fz-key">Tab</kbd><span>Quick Ability Wheel</span></div>
            <div><kbd class="fz-key">Alt</kbd> + <kbd class="fz-key">1–6</kbd><span>Equip a quick slot</span></div>
            <div><kbd class="fz-key">T</kbd><span>Drop training block</span></div>
            <div><kbd class="fz-key">R</kbd><span>Reset the world</span></div>
            <div><kbd class="fz-key">M</kbd><span>Mute / Unmute Audio</span></div>
            <div><kbd class="fz-key">Esc</kbd><span>Pause / Navigate Back</span></div>
          </div>
        </div>
        <div class="controls-card">
          <h3 id="controls-ability">Active Ability</h3>
          <ul class="archive-controls" id="controls-ability-list"></ul>
        </div>
        <button type="button" class="secondary-btn" id="btn-tutorial">Play the controls guide</button>
        <button type="button" class="secondary-btn" id="btn-tutorial-stop" hidden>End controls guide</button>
      </div>
      <label data-section="camera" class="setting-row" title="Adds subtle headbob and impact camera recoil"><span>Camera shake &amp; bob</span><div class="setting-ctrl"><input id="set-camera-motion" type="range" min="0" max="100" step="5"><output id="val-camera-motion" class="setting-val"></output></div></label>
      <label data-section="graphics" class="setting-row" title="Adjusts HDR bloom glow intensity on supernatural abilities"><span>Ability bloom intensity</span><div class="setting-ctrl"><input id="set-bloom-intensity" type="range" min="0" max="200" step="10"><output id="val-bloom-intensity" class="setting-val"></output></div></label>
      <label data-section="audio" class="setting-row" title="Volume multiplier for ability casts, impacts, and destruction"><span>Effects volume</span><div class="setting-ctrl"><input id="set-effects-volume" type="range" min="0" max="100" step="5"><output id="val-effects-volume" class="setting-val"></output></div></label>
      <label data-section="audio" class="setting-row" title="Volume multiplier for city wind, harbor water, and rain"><span>Ambience volume</span><div class="setting-ctrl"><input id="set-ambience" type="range" min="0" max="100" step="5"><output id="val-ambience" class="setting-val"></output></div></label>
      <label data-section="interface" class="setting-row" title="Adjusts menu and HUD scaling (90% – 130%)"><span>Interface scale</span><div class="setting-ctrl"><input id="set-ui-scale" type="range" min="90" max="130" step="5"><output id="val-ui-scale" class="setting-val"></output></div></label>
      <label data-section="accessibility" class="setting-row" title="Increases border contrast and background opacity on menus"><span>High contrast menus</span><div class="setting-ctrl"><input id="set-contrast" type="checkbox"></div></label>
      <label data-section="accessibility" class="setting-row" title="Softens sudden full-screen flashes during casts and detonations"><span>Reduce flashes</span><div class="setting-ctrl"><input id="set-flashes" type="checkbox"></div></label>
      <label data-section="interface" class="setting-row"><span>HUD layout</span><div class="setting-ctrl"><select id="set-hud-mode"><option value="minimal">Minimal</option><option value="standard">Standard</option><option value="detailed">Detailed</option><option value="hidden">Hidden</option><option value="developer">Developer</option></select></div></label>
      <label data-section="interface" class="setting-row"><span>First-use hints</span><div class="setting-ctrl"><input id="set-hints" type="checkbox"></div></label>
      <label data-section="interface" class="setting-row"><span>Show resource numbers</span><div class="setting-ctrl"><input id="set-resource-numbers" type="checkbox"></div></label>
      <label data-section="accessibility" class="setting-row"><span>Reduce camera and menu motion</span><div class="setting-ctrl"><input id="set-reduced-motion" type="checkbox"></div></label>
      <div data-section="developer" class="controls-card">
        <h3>Live diagnostics</h3>
        <p>Press <kbd class="fz-key">F</kbd> during play to inspect frame timing, rendering, nearby objects, and physics. Developer HUD keeps diagnostics visible until you change the layout.</p>
      </div>

      <label data-section="world" class="setting-row" title="Set the current local time of day in minutes"><span>Time of day</span><div class="setting-ctrl"><input id="set-world-time" type="range" min="0" max="1439" step="5"><span class="setting-val" id="val-world-time"></span></div></label>
      <label data-section="world" class="setting-row" title="Automatically advance daylight and sun angle"><span>Day / night cycle</span><div class="setting-ctrl"><input id="set-world-cycle" type="checkbox"></div></label>
      <label data-section="world" class="setting-row" title="Select active atmosphere and sky state"><span>Weather preset</span><div class="setting-ctrl"><select id="set-world-weather"><option value="clear">Clear Sky</option><option value="breezy">Breezy Coast</option><option value="overcast">Overcast</option><option value="rain">Coastal Rain</option><option value="storm">Storm Front</option><option value="mist">Harbor Mist</option></select></div></label>
      <label data-section="world" class="setting-row" title="Controls ambient wind speed and tree/water motion"><span>Wind strength</span><div class="setting-ctrl"><input id="set-world-wind" type="range" min="0" max="100" step="5"><span class="setting-val" id="val-world-wind"></span></div></label>
      <label data-section="world" class="setting-row" title="Sunlight intensity multiplier"><span>Sunlight exposure</span><div class="setting-ctrl"><input id="set-world-sun" type="range" min="50" max="150" step="5"><span class="setting-val" id="val-world-sun"></span></div></label>
      <div data-section="world" class="setting-inline-actions">
        <button type="button" class="secondary-btn" id="btn-settings-open-world">Open full atmosphere sheet</button>
      </div>

      <div data-section="character" class="settings-character-grid">
        ${(Object.keys(CHARACTERS) as CharacterId[]).map((id) => `
          <button type="button" class="sandbox-tile settings-char-card" data-settings-char="${id}" aria-pressed="${this.settings.character === id}">
            <strong>${CHARACTERS[id].name}</strong>
            <span>${CHARACTERS[id].description}</span>
          </button>`).join('')}
      </div>
      <div data-section="character" class="setting-inline-actions">
        <button type="button" class="secondary-btn" id="btn-settings-character-studio">Open 3D Character Studio</button>
      </div>

      <div data-section="sandbox" class="sandbox-grid settings-sandbox-grid">
        <button type="button" class="sandbox-tile" id="btn-settings-spawn">
          <strong>Spawn Objects &amp; Setups</strong>
          <span>Place crates, stone blocks, or load yard presets</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-settings-map">
          <strong>${WORLD_NAME} Map</strong>
          <span>Inspect district streets, waterways &amp; waypoints</span>
        </button>
        <button type="button" class="sandbox-tile" id="btn-settings-return-spawn">
          <strong>Return to Spawn</strong>
          <span>Move cleanly back to safe staging position</span>
        </button>
        <button type="button" class="sandbox-tile danger" id="btn-settings-reset-world">
          <strong>Reset District State</strong>
          <span>Restore all buildings, props, and terrain</span>
        </button>
      </div>

      <div data-section="ability" class="setting-row"><label for="settings-ability">Configure ability</label><div class="setting-ctrl"><select id="settings-ability">
        <option value="flight">Flight</option>
        <option value="super-speed">Super Speed</option><option value="teleport">Teleportation</option><option value="swap">Position Swap</option><option value="intangibility">Intangibility</option><option value="telekinesis">Telekinesis</option><option value="fire">Fire Bending</option><option value="air">Air Bending</option><option value="earth">Earth Bending</option><option value="water">Water Bending</option><option value="portals">Portals</option><option value="size">Size Manipulation</option><option value="lightning">Lightning Manipulation</option><option value="explosion">Explosion Manipulation</option><option value="time">Time Manipulation</option><option value="matter">Matter Manipulation</option><option value="limitless">Limitless</option><option value="clones">Shadow Clones</option>
      </select></div></div>`);
    for (const el of Array.from(list.children) as HTMLElement[]) {
      if (el.dataset.section) continue;
      const id = el.querySelector('input,select')?.id ?? el.id;
      el.dataset.section = id.startsWith('set-ss-') ? 'super-speed' : id.startsWith('set-tp-') ? 'teleport' :
        id.startsWith('set-sw-') ? 'swap' : id.startsWith('set-tk-') || id === 'btn-tk-defaults' ? 'telekinesis' :
        id.startsWith('set-fire-') || id === 'btn-fire-defaults' ? 'fire' :
        id.startsWith('set-air-') || id === 'btn-air-defaults' ? 'air' :
        id.startsWith('set-earth-') || id === 'btn-earth-defaults' ? 'earth' :
        id.startsWith('set-water-') || id === 'btn-water-defaults' ? 'water' :
        id.startsWith('set-portals-') || id === 'btn-portals-defaults' ? 'portals' :
        id.startsWith('set-size-') || id === 'btn-size-defaults' ? 'size' :
        id.includes('phase') || el.classList.contains('phase-settings-help') ? 'intangibility' :
        ['set-sens','set-fov','set-camdist','set-view'].includes(id) ? 'camera' :
        ['set-quality','set-scale'].includes(id) ? 'graphics' : ['set-vol','set-mute'].includes(id) ? 'audio' :
        id === 'set-fx' ? 'accessibility' : 'legacy';
    }
    const graphicsOptions = [
      ['shadows','Shadow quality'], ['vegetation','Vegetation density'],
      ['water','Water quality'], ['distance','Viewing distance'],
    ] as const;
    for (const [key,label] of graphicsOptions) {
      list.insertAdjacentHTML('beforeend', `<label class="setting-row" data-section="graphics"><span>${label}</span>
        <div class="setting-ctrl"><select id="set-env-${key}"><option value="auto">Use preset</option><option value="low">Low</option>
          <option value="medium">Medium</option><option value="high">High</option></select></div></label>`);
      const el = list.querySelector<HTMLSelectElement>(`#set-env-${key}`)!;
      el.addEventListener('change', () => {
        this.settings.environmentGraphics = { ...this.settings.environmentGraphics, [key]: el.value };
        this.callbacks.onSettingsChanged({ ...this.settings });
      });
    }
    const tabs = [
      ['graphics', 'Graphics'],
      ['audio', 'Audio'],
      ['controls', 'Controls'],
      ['camera', 'Camera'],
      ['interface', 'Interface'],
      ['accessibility', 'Accessibility'],
      ['world', 'World'],
      ['character', 'Character'],
      ['ability', 'Ability Tuning'],
      ['sandbox', 'Sandbox Tools'],
      ['developer', 'Developer'],
    ] as const;
    const tabsNav = hud.querySelector<HTMLElement>('.settings-tabs')!;
    tabsNav.innerHTML = tabs.map(([id, label]) =>
      `<button type="button" class="secondary-btn" data-settings-tab="${id}" role="tab" aria-controls="settings-panel">${label}</button>`).join('');
    const settingsTabs = [...tabsNav.querySelectorAll<HTMLButtonElement>('button')];
    settingsTabs.forEach((button, index) => {
      button.addEventListener('click', () => this.setSettingsTab(button.dataset.settingsTab!));
      button.addEventListener('keydown', (event) => {
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 :
          event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? (index + settingsTabs.length - 1) % settingsTabs.length :
          event.key === 'ArrowDown' || event.key === 'ArrowRight' ? (index + 1) % settingsTabs.length : index;
        if (next === index) return;
        event.preventDefault();
        this.setSettingsTab(settingsTabs[next].dataset.settingsTab!);
        settingsTabs[next].focus();
      });
    });
    const ability = hud.querySelector<HTMLSelectElement>('#settings-ability')!;
    ability.addEventListener('change', () => this.setSettingsTab(ability.value));
    const sync = () => {
      this.syncSettingsInputs();
      this.syncSettingsValuesDisplay(this.toolRoot);
      this.applyInterfaceSettings();
      this.callbacks.onSettingsChanged({ ...this.settings });
    };
    hud.querySelector('#btn-tutorial')!.addEventListener('click', () => {
      this.tutorialStep = 1;
      this.syncTutorial();
      if (this.settingsReturnTarget === 'pause' ||
        (this.settingsReturnTarget === 'archive' && this.archiveReturnTarget === 'pause')) this.callbacks.onResume();
      else this.callbacks.onEnterValley(this.settings.ability);
    });
    hud.querySelector('#btn-tutorial-stop')!.addEventListener('click', () => {
      this.tutorialStep = 0;
      this.syncTutorial();
    });
    try {
      if (window.localStorage.getItem('field-zero-controls-guide') === 'complete') {
        updateText(hud.querySelector<HTMLElement>('#btn-tutorial')!, 'Replay the controls guide');
      }
    } catch { /* preferences can be unavailable */ }
    for (const [id, set] of [
      ['camera-motion', (e: HTMLInputElement) => { this.settings.cameraMotion = +e.value / 100; }],
      ['bloom-intensity', (e: HTMLInputElement) => { this.settings.bloomIntensity = +e.value / 100; }],
      ['effects-volume', (e: HTMLInputElement) => { this.settings.effectsVolume = +e.value / 100; }],
      ['ambience', (e: HTMLInputElement) => { this.settings.ambience = +e.value / 100; }],
      ['ui-scale', (e: HTMLInputElement) => { this.settings.uiScale = +e.value; }],
      ['contrast', (e: HTMLInputElement) => { this.settings.highContrast = e.checked; }],
      ['flashes', (e: HTMLInputElement) => { this.settings.reducedFlashes = e.checked; }],
      ['hints', (e: HTMLInputElement) => { this.settings.hints = e.checked; }],
      ['resource-numbers', (e: HTMLInputElement) => { this.settings.resourceNumbers = e.checked; }],
      ['reduced-motion', (e: HTMLInputElement) => { this.settings.reducedMotion = e.checked; }],
      ['hud-mode', (e: HTMLInputElement) => { this.settings.hudMode = e.value as UserSettings['hudMode']; }],
    ] as const) {
      const input = hud.querySelector<HTMLInputElement>(`#set-${id}`)!;
      input.addEventListener('input', () => { set(input); sync(); });
    }
    hud.querySelectorAll<HTMLSelectElement>('[data-rebind]').forEach((select) => {
      select.addEventListener('change', () => {
        const action = select.dataset.rebind as SharedControl;
        this.settings.bindings = { ...this.settings.bindings, [action]: select.value };
        this.syncBindings();
        this.setSettingsTab('controls');
        this.callbacks.onSettingsChanged({ ...this.settings });
      });
    });
    // World inline controls inside Settings
    const wTime = hud.querySelector<HTMLInputElement>('#set-world-time')!;
    const wCycle = hud.querySelector<HTMLInputElement>('#set-world-cycle')!;
    const wWeather = hud.querySelector<HTMLSelectElement>('#set-world-weather')!;
    const wWind = hud.querySelector<HTMLInputElement>('#set-world-wind')!;
    const wSun = hud.querySelector<HTMLInputElement>('#set-world-sun')!;
    wTime.addEventListener('input', () => {
      this.settings.world = { ...this.settings.world, timeMinutes: +wTime.value };
      this.tools.sync(this.settings.world, +wTime.value);
      this.callbacks.setWorldTime(+wTime.value);
      sync();
    });
    wCycle.addEventListener('change', () => {
      this.settings.world = { ...this.settings.world, cycleEnabled: wCycle.checked };
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      sync();
    });
    wWeather.addEventListener('change', () => {
      this.settings.world = { ...this.settings.world, weather: wWeather.value as UserSettings['world']['weather'] };
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      sync();
    });
    wWind.addEventListener('input', () => {
      this.settings.world = { ...this.settings.world, windStrength: +wWind.value / 100 };
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      sync();
    });
    wSun.addEventListener('input', () => {
      this.settings.world = { ...this.settings.world, sunlightMultiplier: +wSun.value / 100 };
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      sync();
    });
    hud.querySelector('#btn-settings-open-world')!.addEventListener('click', () => {
      this.tools.sync(this.settings.world, this.callbacks.currentMinute());
      this.showMenu('world');
    });
    hud.querySelectorAll<HTMLButtonElement>('[data-settings-char]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextChar = btn.dataset.settingsChar as CharacterId;
        if (this.settings.character === nextChar) return;
        this.settings.character = nextChar;
        this.updateLoadout();
        sync();
      });
    });
    hud.querySelector('#btn-settings-character-studio')!.addEventListener('click', () => {
      this.characterReturnTarget = this.settingsReturnTarget === 'pause' ? 'pause' : 'title';
      this.showMenu('character');
    });
    hud.querySelector('#btn-settings-spawn')!.addEventListener('click', () => this.showMenu('spawn'));
    hud.querySelector('#btn-settings-map')!.addEventListener('click', () => this.openMap('settings'));
    hud.querySelector('#btn-settings-return-spawn')!.addEventListener('click', () => this.callbacks.onReturnToSpawn());
    hud.querySelector('#btn-settings-reset-world')!.addEventListener('click', () => this.confirmWorldReset());

    hud.querySelector('#settings-reset-tab')!.addEventListener('click', () => {
      const defaults = DEFAULT_SETTINGS;
      const sections: Record<string, Partial<UserSettings>> = {
        controls: { bindings: { ...defaults.bindings } },
        camera: { sensitivity: defaults.sensitivity, fov: defaults.fov, cameraDistance: defaults.cameraDistance, cameraMotion: defaults.cameraMotion, preferredView: defaults.preferredView },
        graphics: { quality: defaults.quality, renderScale: defaults.renderScale, bloomIntensity: defaults.bloomIntensity, environmentGraphics: { ...defaults.environmentGraphics } },
        audio: { volume: defaults.volume, muted: defaults.muted, ambience: defaults.ambience, effectsVolume: defaults.effectsVolume },
        interface: { hudMode: defaults.hudMode, uiScale: defaults.uiScale, hints: defaults.hints, resourceNumbers: defaults.resourceNumbers },
        accessibility: { highContrast: false, reducedMotion: false, reducedFlashes: false, reducedEffects: false },
        flight: { flightDestruction: defaults.flightDestruction },
        world: { world: { ...defaults.world } },
        'super-speed': { superSpeed: { ...defaults.superSpeed } },
        teleport: { teleport: { ...defaults.teleport } },
        swap: { swap: { ...defaults.swap } },
        intangibility: { phase: { ...defaults.phase } },
        telekinesis: { telekinesis: { ...defaults.telekinesis } },
        fire: { fire: { ...defaults.fire } },
        air: { air: { ...defaults.air } },
        earth: { earth: { ...defaults.earth } },
        water: { water: { ...defaults.water } },
        portals: { portals: { ...defaults.portals } },
        size: { size: { ...defaults.size } },
        lightning: { lightning: { ...defaults.lightning } },
        explosion: { explosion: { ...defaults.explosion } },
        time: { time: { ...defaults.time } },
        matter: { matter: { ...defaults.matter } },
        limitless: { limitless: { ...defaults.limitless } },
        clones: { clones: { ...DEFAULT_CLONE_SETTINGS } },
      };
      if (sections[this.settingsTab]) {
        this.settings = { ...this.settings, ...sections[this.settingsTab] };
        if (this.settingsTab === 'world') {
          this.tools.sync(this.settings.world, this.settings.world.timeMinutes);
          this.callbacks.setWorldTime(this.settings.world.timeMinutes);
        }
        sync();
      }
    });
    hud.querySelector('#settings-reset-all')!.addEventListener('click', () => this.confirm('Reset all settings?',
      'This restores your preferences. The current world state stays as it is.', 'Reset settings', () => {
        const { ability, character } = this.settings;
        this.settings = { ...structuredClone(DEFAULT_SETTINGS), ability, character };
        sync();
        this.tools.sync(this.settings.world, this.settings.world.timeMinutes);
        this.callbacks.setWorldTime(this.settings.world.timeMinutes);
        this.showMenu('settings');
      }));
    this.setSettingsTab(this.settingsTab);
  }

  private setSettingsTab(tab: string): void {
    const ability = this.toolRoot.querySelector<HTMLSelectElement>('#settings-ability')!;
    const abilityIds = ['flight','clones','super-speed','teleport','swap','intangibility','telekinesis','fire','air','earth','water','portals','size','lightning','explosion','time','matter','limitless'];
    const isAbility = abilityIds.includes(tab);
    if (isAbility) ability.value = tab;
    this.settingsTab = tab === 'ability' ? ability.value : tab;
    const showAbilities = isAbility || tab === 'ability';
    try {
      window.localStorage.setItem('field-zero-settings-tab', showAbilities ? 'ability' : tab);
    } catch { /* ignore storage restrictions */ }
    this.toolRoot.querySelectorAll<HTMLElement>('.settings-list [data-section]').forEach((item) => {
      item.hidden = !(item.dataset.section === this.settingsTab || (showAbilities && item.dataset.section === 'ability'));
    });
    const activeTabKey = showAbilities ? 'ability' : tab;
    this.toolRoot.querySelectorAll<HTMLButtonElement>('[data-settings-tab]').forEach((b) => {
      const active = b.dataset.settingsTab === activeTabKey;
      b.setAttribute('aria-pressed', String(active));
      b.setAttribute('aria-selected', String(active));
      b.tabIndex = active ? 0 : -1;
    });
    const titleMap: Record<string, string> = {
      graphics: 'Graphics', audio: 'Audio', controls: 'Controls', camera: 'Camera',
      interface: 'Interface', accessibility: 'Accessibility', world: 'World', character: 'Character',
      ability: 'Ability Tuning', sandbox: 'Sandbox Tools', developer: 'Developer',
    };
    const titleEl = this.toolRoot.querySelector<HTMLElement>('#settings-section-title');
    if (titleEl) {
      titleEl.textContent = showAbilities
        ? 'Ability Tuning'
        : (titleMap[tab] ?? 'Settings');
    }
    this.toolRoot.querySelector<HTMLButtonElement>('#settings-reset-tab')!.hidden =
       tab === 'character' || tab === 'sandbox' || tab === 'developer';
    if (tab === 'controls') {
      const entry = ABILITY_CATALOG.find((a) => a.id === this.settings.ability)!;
      this.toolRoot.querySelector('#controls-ability')!.textContent = `${entry.name} · Active Technique`;
      this.toolRoot.querySelector('#controls-ability-list')!.innerHTML = this.abilityBindings(entry.id);
    }
  }

  public confirmWorldReset(): void {
    this.confirm('Reset the world?', 'Restores structures, terrain and props to their starting state.',
      'Reset world', this.callbacks.onReset);
  }

  public showSessionNotice(text: string, kind: NoticeKind = 'warning'): void {
    this.notices.show(this.keys(playerFeedback(text)), kind);
  }

  private confirm(title: string, copy: string, label: string, action: () => void): void {
    this.confirmReturn = this.menuScreen;
    this.confirmAction = action;
    this.toolRoot.querySelector('#confirm-title')!.textContent = title;
    this.toolRoot.querySelector('#confirm-copy')!.textContent = copy;
    this.toolRoot.querySelector('#confirm-action')!.textContent = label;
    this.showMenu('confirm');
  }

  public showLockPrompt(): void { this.showMenu('lock'); }

  public setPlacement(status?: string): void {
    this.gameplayHudEl.classList.toggle('placing', status !== undefined);
    this.toolRoot.querySelector('#placement-hud')!.classList.toggle('hidden', status === undefined);
    this.toolRoot.querySelector('#placement-status')!.textContent = status ?? '';
  }

  public setWorldInteraction(status: string): void {
    const prompt = this.toolRoot.querySelector('#world-interaction')!;
    const instruction = this.keys(status);
    if (prompt.textContent === instruction) return;
    prompt.textContent = instruction;
    prompt.classList.toggle('hidden', !status);
  }

  public updateMapPose(pose: MapPose): void {
    this.tools.pose = pose;
    const badge = this.toolRoot.querySelector('#waypoint-hud')!;
    const target = this.tools.waypoint;
    badge.classList.toggle('hidden', !target);
    if (!target) return;
    const x = target[0] - pose.x, z = target[1] - pose.z;
    const degrees = (Math.atan2(x, -z) * 180 / Math.PI + 360 + 22.5) % 360;
    const text = `◇  ${['N','NE','E','SE','S','SW','W','NW'][Math.floor(degrees / 45)]} · ${Math.round(Math.hypot(x,z))} m`;
    if (badge.textContent !== text) badge.textContent = text;
  }

  private wireCharacterPreview(hud: HTMLElement): void {
    const preview = hud.querySelector<HTMLElement>('#character-preview')!;
    const rotate = (dx: number, dy = 0) => this.callbacks.onPreviewRotate(dx, dy);
    const zoom = (delta: number) => this.callbacks.onPreviewZoom(delta);
    const controls: [string, () => void][] = [
      ['left', () => rotate(24)], ['right', () => rotate(-24)],
      ['in', () => zoom(-0.34)], ['out', () => zoom(0.34)],
    ];
    for (const [id, action] of controls) hud.querySelector(`#btn-preview-${id}`)!.addEventListener('click', action);
    preview.addEventListener('pointerdown', (event) => {
      if (event.target === preview && event.button === 0) preview.setPointerCapture(event.pointerId);
    });
    preview.addEventListener('pointermove', (event) => {
      if (preview.hasPointerCapture(event.pointerId)) rotate(event.movementX, event.movementY);
    });
    preview.addEventListener('wheel', (event) => {
      event.preventDefault();
      zoom(Math.sign(event.deltaY) * 0.18);
    }, { passive: false });
    preview.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') rotate(24);
      else if (event.key === 'ArrowRight') rotate(-24);
      else if (event.key === 'ArrowUp') rotate(0, -18);
      else if (event.key === 'ArrowDown') rotate(0, 18);
      else if (event.key === '+' || event.key === '=') zoom(-0.28);
      else if (event.key === '-') zoom(0.28);
      else return;
      event.preventDefault();
    });
  }

  private wireSettingsInputs(hud: HTMLElement): void {
    const sensEl = hud.querySelector<HTMLInputElement>('#set-sens')!;
    const fovEl = hud.querySelector<HTMLInputElement>('#set-fov')!;
    const distEl = hud.querySelector<HTMLInputElement>('#set-camdist')!;
    const qualEl = hud.querySelector<HTMLSelectElement>('#set-quality')!;
    const scaleEl = hud.querySelector<HTMLInputElement>('#set-scale')!;
    const viewEl = hud.querySelector<HTMLSelectElement>('#set-view')!;
    const volEl = hud.querySelector<HTMLInputElement>('#set-vol')!;
    const muteEl = hud.querySelector<HTMLInputElement>('#set-mute')!;
    const fxEl = hud.querySelector<HTMLInputElement>('#set-fx')!;

    const emit = () => {
      this.syncSettingsValuesDisplay(hud);
      this.applyInterfaceSettings();
      this.callbacks.onSettingsChanged({ ...this.settings });
    };
    const flightDestruction = hud.querySelector<HTMLInputElement>('#set-flight-destruction')!;
    flightDestruction.addEventListener('input', () => {
      this.settings.flightDestruction = Number(flightDestruction.value) / 100;
      emit();
    });

    sensEl.addEventListener('input', () => {
      this.settings.sensitivity = Number(sensEl.value) * 0.001;
      emit();
    });
    fovEl.addEventListener('input', () => {
      this.settings.fov = Number(fovEl.value);
      emit();
    });
    distEl.addEventListener('input', () => {
      this.settings.cameraDistance = Number(distEl.value);
      emit();
    });
    qualEl.addEventListener('change', () => {
      const q = qualEl.value as QualityPreset;
      this.settings.quality = q;
      this.settings.renderScale = QUALITY_PRESETS[q].renderScale;
      scaleEl.value = String(Math.round(this.settings.renderScale * 100));
      emit();
    });
    scaleEl.addEventListener('input', () => {
      this.settings.renderScale = Number(scaleEl.value) / 100;
      emit();
    });
    viewEl.addEventListener('change', () => {
      this.settings.preferredView = viewEl.value as ViewMode;
      emit();
    });
    volEl.addEventListener('input', () => {
      this.settings.volume = Number(volEl.value) / 100;
      emit();
    });
    muteEl.addEventListener('change', () => {
      this.settings.muted = muteEl.checked;
      this.setMuteDisplay(this.settings.muted);
      emit();
    });
    fxEl.addEventListener('change', () => {
      this.settings.reducedEffects = fxEl.checked;
      emit();
    });

    const phasePolicy = hud.querySelector<HTMLSelectElement>('#set-phase-policy')!;
    phasePolicy.addEventListener('change', () => {
      this.settings.phase.policy = phasePolicy.value as PhasePolicy;
      emit();
    });
    for (const { key, scale } of phaseRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-phase-${key}`)!;
      slider.addEventListener('input', () => {
        const phase = this.settings.phase;
        phase[key] = Number(slider.value) / scale;
        phase.sprint = Math.max(phase.speed, phase.sprint);
        hud.querySelector<HTMLInputElement>('#set-phase-sprint')!.value = String(phase.sprint);
        emit();
      });
    }
    for (const { key } of phaseToggles) {
      const checkbox = hud.querySelector<HTMLInputElement>(`#set-phase-${key}`)!;
      checkbox.addEventListener('change', () => {
        this.settings.phase[key] = checkbox.checked;
        emit();
      });
    }
    hud.querySelector('#btn-phase-defaults')!.addEventListener('click', () => {
      this.settings.phase = { ...DEFAULT_PHASE_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    const ssMaxEl = hud.querySelector<HTMLInputElement>('#set-ss-max')!;
    const ssScaleEl = hud.querySelector<HTMLInputElement>('#set-ss-scale')!;
    const ssPWalkEl = hud.querySelector<HTMLInputElement>('#set-ss-pwalk')!;
    const ssDurEl = hud.querySelector<HTMLInputElement>('#set-ss-dur')!;
    const ssVfxEl = hud.querySelector<HTMLSelectElement>('#set-ss-vfx')!;
    const ssIntEl = hud.querySelector<HTMLInputElement>('#set-ss-intensity')!;
    const ssWallEl = hud.querySelector<HTMLInputElement>('#set-ss-wall')!;
    const ssWaterEl = hud.querySelector<HTMLInputElement>('#set-ss-water')!;
    const ssDestructEl = hud.querySelector<HTMLInputElement>('#set-ss-destruct')!;
    const ssReachEl = hud.querySelector<HTMLInputElement>('#set-ss-reach')!;

    ssMaxEl.addEventListener('input', () => {
      this.settings.superSpeed.maxSprintSpeed = Number(ssMaxEl.value);
      emit();
    });
    ssScaleEl.addEventListener('input', () => {
      this.settings.superSpeed.perceptionScale = Number(ssScaleEl.value) / 100;
      emit();
    });
    ssPWalkEl.addEventListener('input', () => {
      this.settings.superSpeed.perceptionWalkSpeed = Number(ssPWalkEl.value);
      emit();
    });
    ssDurEl.addEventListener('input', () => {
      this.settings.superSpeed.perceptionDurationSec = Number(ssDurEl.value);
      emit();
    });
    ssVfxEl.addEventListener('change', () => {
      this.settings.superSpeed.vfxStyle = ssVfxEl.value as SuperSpeedVfxStyle;
      emit();
    });
    ssIntEl.addEventListener('input', () => {
      this.settings.superSpeed.effectIntensity = Number(ssIntEl.value) / 100;
      emit();
    });
    ssWallEl.addEventListener('change', () => {
      this.settings.superSpeed.wallRunEnabled = ssWallEl.checked;
      emit();
    });
    ssWaterEl.addEventListener('change', () => {
      this.settings.superSpeed.waterRunEnabled = ssWaterEl.checked;
      emit();
    });
    ssDestructEl.addEventListener('change', () => {
      this.settings.superSpeed.impactDestruction = ssDestructEl.checked;
      emit();
    });
    ssReachEl.addEventListener('change', () => {
      this.settings.superSpeed.extendedReach = ssReachEl.checked;
      emit();
    });

    hud.querySelector('#btn-ss-defaults')!.addEventListener('click', () => {
      this.settings.superSpeed = { ...DEFAULT_SUPER_SPEED_SETTINGS };
      this.syncSettingsInputs();
      this.callbacks.onSettingsChanged({ ...this.settings });
    });

    const tpRangeEl = hud.querySelector<HTMLInputElement>('#set-tp-range')!;
    const tpCdEl = hud.querySelector<HTMLInputElement>('#set-tp-cd')!;
    const tpMomEl = hud.querySelector<HTMLSelectElement>('#set-tp-mom')!;
    const tpAirEl = hud.querySelector<HTMLInputElement>('#set-tp-air')!;
    const tpAirDistEl = hud.querySelector<HTMLInputElement>('#set-tp-airdist')!;
    const tpLedgeEl = hud.querySelector<HTMLInputElement>('#set-tp-ledge')!;
    const tpCarryEl = hud.querySelector<HTMLInputElement>('#set-tp-carry')!;
    const tpPreviewEl = hud.querySelector<HTMLSelectElement>('#set-tp-preview')!;
    const tpIntEl = hud.querySelector<HTMLInputElement>('#set-tp-intensity')!;
    const tpFlashesEl = hud.querySelector<HTMLInputElement>('#set-tp-flashes')!;

    tpRangeEl.addEventListener('input', () => {
      this.settings.teleport.range = Number(tpRangeEl.value);
      emit();
    });
    tpCdEl.addEventListener('input', () => {
      this.settings.teleport.cooldownSec = Number(tpCdEl.value) / 100;
      emit();
    });
    tpMomEl.addEventListener('change', () => {
      this.settings.teleport.momentumMode = tpMomEl.value as TeleportMomentumMode;
      emit();
    });
    tpAirEl.addEventListener('change', () => {
      this.settings.teleport.airBlinkEnabled = tpAirEl.checked;
      emit();
    });
    tpAirDistEl.addEventListener('input', () => {
      this.settings.teleport.defaultAirDistance = Number(tpAirDistEl.value);
      emit();
    });
    tpLedgeEl.addEventListener('change', () => {
      this.settings.teleport.ledgeAssistEnabled = tpLedgeEl.checked;
      emit();
    });
    tpCarryEl.addEventListener('change', () => {
      this.settings.teleport.carryTeleportEnabled = tpCarryEl.checked;
      emit();
    });
    for (const [selector, key] of [['mass', 'passengerMaxMass'], ['dimension', 'passengerMaxDimension']] as const) {
      const input = hud.querySelector<HTMLInputElement>(selector === 'mass' ? '#set-tp-passengerMass' : '#set-tp-passengerDimension')!;
      input.addEventListener('input', () => {
        this.settings.teleport[key] = Number(input.value);
        emit();
      });
    }
    tpPreviewEl.addEventListener('change', () => {
      this.settings.teleport.previewDetail = tpPreviewEl.value as TeleportPreviewDetail;
      emit();
    });
    tpIntEl.addEventListener('input', () => {
      this.settings.teleport.effectIntensity = Number(tpIntEl.value) / 100;
      emit();
    });
    tpFlashesEl.addEventListener('change', () => {
      this.settings.teleport.reducedFlashes = tpFlashesEl.checked;
      emit();
    });

    hud.querySelector('#btn-tp-defaults')!.addEventListener('click', () => {
      this.settings.teleport = { ...DEFAULT_TELEPORT_SETTINGS };
      this.syncSettingsInputs();
      this.callbacks.onSettingsChanged({ ...this.settings });
    });

    const swRangeEl = hud.querySelector<HTMLInputElement>('#set-sw-range')!;
    const swSpanEl = hud.querySelector<HTMLInputElement>('#set-sw-span')!;
    const swCdEl = hud.querySelector<HTMLInputElement>('#set-sw-cd')!;
    const swMomEl = hud.querySelector<HTMLSelectElement>('#set-sw-mom')!;
    const swAlignEl = hud.querySelector<HTMLSelectElement>('#set-sw-align')!;
    const swAssistEl = hud.querySelector<HTMLSelectElement>('#set-sw-assist')!;
    const swMassEl = hud.querySelector<HTMLInputElement>('#set-sw-mass')!;
    const swDimEl = hud.querySelector<HTMLInputElement>('#set-sw-dim')!;
    const swIntEl = hud.querySelector<HTMLInputElement>('#set-sw-intensity')!;
    const swFlashesEl = hud.querySelector<HTMLInputElement>('#set-sw-flashes')!;

    swRangeEl.addEventListener('input', () => {
      this.settings.swap.range = Number(swRangeEl.value);
      if (this.settings.swap.pairSpan < this.settings.swap.range) {
        this.settings.swap.pairSpan = this.settings.swap.range;
        swSpanEl.value = String(this.settings.swap.pairSpan);
      }
      emit();
    });
    swSpanEl.addEventListener('input', () => {
      this.settings.swap.pairSpan = Math.max(this.settings.swap.range, Number(swSpanEl.value));
      swSpanEl.value = String(this.settings.swap.pairSpan);
      emit();
    });
    swCdEl.addEventListener('input', () => {
      this.settings.swap.cooldownSec = Number(swCdEl.value) / 100;
      emit();
    });
    swMomEl.addEventListener('change', () => {
      this.settings.swap.momentumMode = swMomEl.value as SwapMomentumMode;
      emit();
    });
    swAlignEl.addEventListener('change', () => {
      this.settings.swap.slotAlignment = swAlignEl.value as SwapSlotAlignment;
      emit();
    });
    swAssistEl.addEventListener('change', () => {
      this.settings.swap.targetAssist = swAssistEl.value as SwapAssistMode;
      emit();
    });
    swMassEl.addEventListener('input', () => {
      this.settings.swap.maxMass = Number(swMassEl.value);
      emit();
    });
    swDimEl.addEventListener('input', () => {
      this.settings.swap.maxDimension = Number(swDimEl.value);
      emit();
    });
    swIntEl.addEventListener('input', () => {
      this.settings.swap.effectIntensity = Number(swIntEl.value) / 100;
      emit();
    });
    swFlashesEl.addEventListener('change', () => {
      this.settings.swap.reducedFlashes = swFlashesEl.checked;
      emit();
    });

    hud.querySelector('#btn-sw-defaults')!.addEventListener('click', () => {
      this.settings.swap = { ...DEFAULT_SWAP_SETTINGS };
      this.syncSettingsInputs();
      this.callbacks.onSettingsChanged({ ...this.settings });
    });

    for (const { key, scale } of tkRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-tk-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.telekinesis[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of tkToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-tk-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.telekinesis[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-tk-defaults')!.addEventListener('click', () => {
      this.settings.telekinesis = { ...DEFAULT_TELEKINESIS_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of fireRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-fire-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.fire[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of fireToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-fire-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.fire[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-fire-defaults')!.addEventListener('click', () => {
      this.settings.fire = { ...DEFAULT_FIRE_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of airRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-air-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.air[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of airToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-air-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.air[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-air-defaults')!.addEventListener('click', () => {
      this.settings.air = { ...DEFAULT_AIR_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of earthRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-earth-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.earth[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of earthToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-earth-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.earth[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-earth-defaults')!.addEventListener('click', () => {
      this.settings.earth = { ...DEFAULT_EARTH_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of waterRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-water-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.water[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of waterToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-water-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.water[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-water-defaults')!.addEventListener('click', () => {
      this.settings.water = { ...DEFAULT_WATER_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    const pMomEl = hud.querySelector<HTMLSelectElement>('#set-portals-momentumMode')!;
    const pResEl = hud.querySelector<HTMLSelectElement>('#set-portals-portalResolution')!;
    pMomEl.addEventListener('change', () => {
      this.settings.portals.momentumMode = pMomEl.value as PortalMomentumMode;
      emit();
    });
    pResEl.addEventListener('change', () => {
      this.settings.portals.portalResolution = pResEl.value as PortalResolutionMode;
      emit();
    });
    for (const { key, scale } of portalsRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-portals-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.portals[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of portalsToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-portals-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.portals[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-portals-defaults')!.addEventListener('click', () => {
      this.settings.portals = { ...DEFAULT_PORTALS_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key } of sizeRanges) {
      hud.querySelector<HTMLInputElement>(`#set-size-${key}`)!.addEventListener('input', (e) => {
        this.settings.size[key] = Number((e.target as HTMLInputElement).value);
        this.syncSettingsValuesDisplay(hud);
        emit();
      });
    }
    hud.querySelector<HTMLSelectElement>('#set-size-massPolicy')!.addEventListener('change', (e) => {
      this.settings.size.massPolicy = (e.target as HTMLSelectElement).value as 'density' | 'fixed';
      emit();
    });
    hud.querySelector<HTMLSelectElement>('#set-size-momentumPolicy')!.addEventListener('change', (e) => {
      this.settings.size.momentumPolicy = (e.target as HTMLSelectElement).value as 'preserve' | 'momentum';
      emit();
    });
    hud.querySelector<HTMLSelectElement>('#set-size-carryScalePolicy')!.addEventListener('change', (e) => {
      this.settings.size.carryScalePolicy = (e.target as HTMLSelectElement).value as 'scaled' | 'fixed';
      emit();
    });
    for (const { key } of sizeToggles) {
      hud.querySelector<HTMLInputElement>(`#set-size-${key}`)!.addEventListener('change', (e) => {
        this.settings.size[key] = (e.target as HTMLInputElement).checked;
        emit();
      });
    }
    hud.querySelector('#btn-size-defaults')!.addEventListener('click', () => {
      this.settings.size = { ...DEFAULT_SIZE_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of lightningRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-lightning-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.lightning[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of lightningToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-lightning-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.lightning[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-lightning-defaults')!.addEventListener('click', () => {
      this.settings.lightning = { ...DEFAULT_LIGHTNING_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });

    for (const { key, scale } of explosionRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-explosion-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.explosion[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of explosionToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-explosion-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.explosion[key] = box.checked;
        emit();
      });
    }
    hud.querySelector('#btn-explosion-defaults')!.addEventListener('click', () => {
      this.settings.explosion = { ...DEFAULT_EXPLOSION_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });
    for (const { key } of LIMITLESS_RANGES) {
      const input = hud.querySelector<HTMLInputElement>(`#set-limitless-${key}`)!;
      input.addEventListener('input', () => {
        this.settings.limitless[key] = Number(input.value);
        emit();
      });
    }
    for (const { key } of LIMITLESS_TOGGLES) {
      const input = hud.querySelector<HTMLInputElement>(`#set-limitless-${key}`)!;
      input.addEventListener('change', () => {
        this.settings.limitless[key] = input.checked;
        emit();
      });
    }
    const purpleMode = hud.querySelector<HTMLSelectElement>('#set-limitless-purpleMode')!;
    purpleMode.addEventListener('change', () => {
      const mode = purpleMode.value;
      this.settings.limitless.purpleMode = mode === 'erase' || mode === 'fragment' ? mode : 'carve';
      emit();
    });
    hud.querySelector('#btn-limitless-extreme')!.addEventListener('click', () => {
      this.settings.limitless = parseLimitlessSettings(EXTREME_LIMITLESS_SETTINGS);
      this.syncSettingsInputs();
      emit();
    });
    for (const { key, scale } of cloneRanges) {
      const slider = hud.querySelector<HTMLInputElement>(`#set-clones-${key}`)!;
      slider.addEventListener('input', () => {
        this.settings.clones[key] = Number(slider.value) / scale;
        emit();
      });
    }
    for (const { key } of cloneToggles) {
      const box = hud.querySelector<HTMLInputElement>(`#set-clones-${key}`)!;
      box.addEventListener('change', () => {
        this.settings.clones[key] = box.checked;
        emit();
      });
    }
    const cloneReleaseSel = hud.querySelector<HTMLSelectElement>('#set-clones-defaultReleaseBehavior')!;
    cloneReleaseSel.addEventListener('change', () => {
      this.settings.clones.defaultReleaseBehavior = cloneReleaseSel.value as ReleaseBehavior;
      emit();
    });
    hud.querySelector('#btn-clones-defaults')!.addEventListener('click', () => {
      this.settings.clones = { ...DEFAULT_CLONE_SETTINGS };
      this.syncSettingsInputs();
      emit();
    });
    for (const mode of restorationModes) {
      const group = restorationSettings[mode];
      for (const [key] of group.sliders) {
        const slider = hud.querySelector<HTMLInputElement>(`#set-${mode}-${key}`)!;
        slider.addEventListener('input', () => {
          Object.assign(this.settings[mode], { [key]: Number(slider.value) });
          emit();
        });
      }
      for (const [key] of group.toggles) {
        const toggle = hud.querySelector<HTMLInputElement>(`#set-${mode}-${key}`)!;
        toggle.addEventListener('change', () => {
          Object.assign(this.settings[mode], { [key]: toggle.checked });
          emit();
        });
      }
    }
  }

  private syncBindings(): void {
    const { bindings } = this.settings;
    this.toolRoot.querySelectorAll<HTMLElement>('[data-bind]').forEach((key) => {
      const action = key.dataset.bind as SharedControl;
      updateText(key, controlKeyLabel(bindings[action]));
    });
    this.toolRoot.querySelectorAll<HTMLSelectElement>('[data-rebind]').forEach((select) => {
      const action = select.dataset.rebind as SharedControl;
      select.value = bindings[action];
      for (const option of select.options) {
        option.disabled = option.value !== select.value && Object.values(bindings).includes(option.value);
      }
    });
    this.drawAbilityControls();
    if (this.tutorialStep) this.syncTutorial();
  }

  private keys(text: string): string {
    return controlCopy(text, this.settings.bindings);
  }

  private syncSettingsInputs(): void {
    this.syncBindings();
    const control = (id: string) => this.toolRoot.querySelector<HTMLInputElement>(`#set-${id}`)!;
    for (const mode of restorationModes) {
      const values: Record<string, number | boolean> = { ...this.settings[mode] };
      for (const [key] of restorationSettings[mode].sliders) {
        control(`${mode}-${key}`).value = String(values[key]);
      }
      for (const [key] of restorationSettings[mode].toggles) {
        control(`${mode}-${key}`).checked = Boolean(values[key]);
      }
    }
    control('camera-motion').value = String(Math.round(this.settings.cameraMotion * 100));
    control('bloom-intensity').value = String(Math.round(this.settings.bloomIntensity * 100));
    control('effects-volume').value = String(Math.round(this.settings.effectsVolume * 100));
    this.toolRoot.querySelector('#val-camera-motion')!.textContent = `${Math.round(this.settings.cameraMotion * 100)}%`;
    this.toolRoot.querySelector('#val-bloom-intensity')!.textContent = `${Math.round(this.settings.bloomIntensity * 100)}%`;
    this.toolRoot.querySelector('#val-effects-volume')!.textContent = `${Math.round(this.settings.effectsVolume * 100)}%`;
    control('ambience').value = String(Math.round(this.settings.ambience * 100));
    control('ui-scale').value = String(this.settings.uiScale);
    control('contrast').checked = this.settings.highContrast;
    control('flashes').checked = this.settings.reducedFlashes;
    control('hud-mode').value = this.settings.hudMode;
    this.root.querySelector<HTMLInputElement>('#set-hints')!.checked = this.settings.hints;
    this.root.querySelector<HTMLInputElement>('#set-resource-numbers')!.checked = this.settings.resourceNumbers;
    this.root.querySelector<HTMLInputElement>('#set-reduced-motion')!.checked = this.settings.reducedMotion;
    this.toolRoot.querySelector('#val-ambience')!.textContent = `${Math.round(this.settings.ambience * 100)}%`;
    this.toolRoot.querySelector('#val-ui-scale')!.textContent = `${this.settings.uiScale}%`;
    const sensEl = this.root.querySelector<HTMLInputElement>('#set-sens');
    if (!sensEl) return;
    sensEl.value = (this.settings.sensitivity * 1000).toFixed(1);
    this.root.querySelector<HTMLInputElement>('#set-fov')!.value = String(this.settings.fov);
    this.root.querySelector<HTMLInputElement>('#set-camdist')!.value = this.settings.cameraDistance.toFixed(1);
    this.root.querySelector<HTMLInputElement>('#set-flight-destruction')!.value = String(Math.round(this.settings.flightDestruction * 100));
    for (const key of Object.keys(this.settings.environmentGraphics) as (keyof EnvironmentGraphics)[]) {
      this.root.querySelector<HTMLSelectElement>(`#set-env-${key}`)!.value = this.settings.environmentGraphics[key];
    }
    this.root.querySelector<HTMLSelectElement>('#set-quality')!.value = this.settings.quality;
    this.root.querySelector<HTMLInputElement>('#set-scale')!.value = String(
      Math.round(this.settings.renderScale * 100)
    );
    this.root.querySelector<HTMLSelectElement>('#set-view')!.value = this.settings.preferredView;
    this.root.querySelector<HTMLInputElement>('#set-vol')!.value = String(
      Math.round(this.settings.volume * 100)
    );
    this.root.querySelector<HTMLInputElement>('#set-mute')!.checked = this.settings.muted;
    this.root.querySelector<HTMLInputElement>('#set-fx')!.checked = this.settings.reducedEffects;

    const w = this.settings.world;
    control('world-time').value = String(Math.floor(w.timeMinutes));
    control('world-cycle').checked = w.cycleEnabled;
    this.toolRoot.querySelector<HTMLSelectElement>('#set-world-weather')!.value = w.weather;
    control('world-wind').value = String(Math.round(w.windStrength * 100));
    control('world-sun').value = String(Math.round(w.sunlightMultiplier * 100));
    this.toolRoot.querySelectorAll<HTMLButtonElement>('[data-settings-char]').forEach((btn) =>
      btn.setAttribute('aria-pressed', String(btn.dataset.settingsChar === this.settings.character)));

    const ss = this.settings.superSpeed;
    this.root.querySelector<HTMLInputElement>('#set-ss-max')!.value = String(ss.maxSprintSpeed);
    this.root.querySelector<HTMLInputElement>('#set-ss-scale')!.value = String(Math.round(ss.perceptionScale * 100));
    this.root.querySelector<HTMLInputElement>('#set-ss-pwalk')!.value = String(ss.perceptionWalkSpeed);
    this.root.querySelector<HTMLInputElement>('#set-ss-dur')!.value = String(ss.perceptionDurationSec);
    this.root.querySelector<HTMLSelectElement>('#set-ss-vfx')!.value = ss.vfxStyle;
    this.root.querySelector<HTMLInputElement>('#set-ss-intensity')!.value = String(Math.round(ss.effectIntensity * 100));
    this.root.querySelector<HTMLInputElement>('#set-ss-wall')!.checked = ss.wallRunEnabled;
    this.root.querySelector<HTMLInputElement>('#set-ss-water')!.checked = ss.waterRunEnabled;
    this.root.querySelector<HTMLInputElement>('#set-ss-destruct')!.checked = ss.impactDestruction;
    this.root.querySelector<HTMLInputElement>('#set-ss-reach')!.checked = ss.extendedReach;

    const tp = this.settings.teleport;
    this.root.querySelector<HTMLInputElement>('#set-tp-range')!.value = String(tp.range);
    this.root.querySelector<HTMLInputElement>('#set-tp-cd')!.value = String(Math.round(tp.cooldownSec * 100));
    this.root.querySelector<HTMLSelectElement>('#set-tp-mom')!.value = tp.momentumMode;
    this.root.querySelector<HTMLInputElement>('#set-tp-air')!.checked = tp.airBlinkEnabled;
    this.root.querySelector<HTMLInputElement>('#set-tp-airdist')!.value = String(tp.defaultAirDistance);
    this.root.querySelector<HTMLInputElement>('#set-tp-ledge')!.checked = tp.ledgeAssistEnabled;
    this.root.querySelector<HTMLInputElement>('#set-tp-carry')!.checked = tp.carryTeleportEnabled;
    this.root.querySelector<HTMLInputElement>('#set-tp-passengerMass')!.value = String(tp.passengerMaxMass);
    this.root.querySelector<HTMLInputElement>('#set-tp-passengerDimension')!.value = String(tp.passengerMaxDimension);
    this.root.querySelector<HTMLSelectElement>('#set-tp-preview')!.value = tp.previewDetail;
    this.root.querySelector<HTMLInputElement>('#set-tp-intensity')!.value = String(Math.round(tp.effectIntensity * 100));
    this.root.querySelector<HTMLInputElement>('#set-tp-flashes')!.checked = tp.reducedFlashes;

    const sw = this.settings.swap;
    this.root.querySelector<HTMLInputElement>('#set-sw-range')!.value = String(sw.range);
    this.root.querySelector<HTMLInputElement>('#set-sw-span')!.value = String(sw.pairSpan);
    this.root.querySelector<HTMLInputElement>('#set-sw-cd')!.value = String(Math.round(sw.cooldownSec * 100));
    this.root.querySelector<HTMLSelectElement>('#set-sw-mom')!.value = sw.momentumMode;
    this.root.querySelector<HTMLSelectElement>('#set-sw-align')!.value = sw.slotAlignment;
    this.root.querySelector<HTMLSelectElement>('#set-sw-assist')!.value = sw.targetAssist;
    this.root.querySelector<HTMLInputElement>('#set-sw-mass')!.value = String(sw.maxMass);
    this.root.querySelector<HTMLInputElement>('#set-sw-dim')!.value = sw.maxDimension.toFixed(1);
    this.root.querySelector<HTMLInputElement>('#set-sw-intensity')!.value = String(Math.round(sw.effectIntensity * 100));
    this.root.querySelector<HTMLInputElement>('#set-sw-flashes')!.checked = sw.reducedFlashes;

    const phase = this.settings.phase;
    this.root.querySelector<HTMLSelectElement>('#set-phase-policy')!.value = phase.policy;
    for (const { key, scale } of phaseRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-phase-${key}`)!.value = String(phase[key] * scale);
    }
    for (const { key } of phaseToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-phase-${key}`)!.checked = phase[key];
    }
    const tk = this.settings.telekinesis;
    for (const { key, scale } of tkRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-tk-${key}`)!.value = String(tk[key] * scale);
    }
    for (const { key } of tkToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-tk-${key}`)!.checked = tk[key];
    }
    const fire = this.settings.fire;
    for (const { key, scale } of fireRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-fire-${key}`)!.value = String(fire[key] * scale);
    }
    for (const { key } of fireToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-fire-${key}`)!.checked = fire[key];
    }
    const air = this.settings.air;
    for (const { key, scale } of airRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-air-${key}`)!.value = String(air[key] * scale);
    }
    for (const { key } of airToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-air-${key}`)!.checked = air[key];
    }
    const earth = this.settings.earth;
    for (const { key, scale } of earthRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-earth-${key}`)!.value = String(earth[key] * scale);
    }
    for (const { key } of earthToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-earth-${key}`)!.checked = earth[key];
    }
    const water = this.settings.water;
    for (const { key, scale } of waterRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-water-${key}`)!.value = String(water[key] * scale);
    }
    for (const { key } of waterToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-water-${key}`)!.checked = water[key];
    }
    const portals = this.settings.portals;
    this.root.querySelector<HTMLSelectElement>('#set-portals-momentumMode')!.value = portals.momentumMode;
    this.root.querySelector<HTMLSelectElement>('#set-portals-portalResolution')!.value = portals.portalResolution;
    for (const { key, scale } of portalsRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-portals-${key}`)!.value = String(portals[key] * scale);
    }
    for (const { key } of portalsToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-portals-${key}`)!.checked = portals[key];
    }
    const size = this.settings.size;
    for (const { key } of sizeRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-size-${key}`)!.value = String(size[key]);
    }
    this.root.querySelector<HTMLSelectElement>('#set-size-massPolicy')!.value = size.massPolicy;
    this.root.querySelector<HTMLSelectElement>('#set-size-momentumPolicy')!.value = size.momentumPolicy;
    this.root.querySelector<HTMLSelectElement>('#set-size-carryScalePolicy')!.value = size.carryScalePolicy;
    for (const { key } of sizeToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-size-${key}`)!.checked = size[key];
    }
    const lightning = this.settings.lightning;
    for (const { key, scale } of lightningRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-lightning-${key}`)!.value = String(lightning[key] * scale);
    }
    for (const { key } of lightningToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-lightning-${key}`)!.checked = lightning[key];
    }
    const explosion = this.settings.explosion;
    for (const { key, scale } of explosionRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-explosion-${key}`)!.value = String(explosion[key] * scale);
    }
    for (const { key } of explosionToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-explosion-${key}`)!.checked = explosion[key];
    }
    for (const { key } of LIMITLESS_RANGES) {
      this.root.querySelector<HTMLInputElement>(`#set-limitless-${key}`)!.value = String(this.settings.limitless[key]);
    }
    for (const { key } of LIMITLESS_TOGGLES) {
      this.root.querySelector<HTMLInputElement>(`#set-limitless-${key}`)!.checked = this.settings.limitless[key];
    }
    this.root.querySelector<HTMLSelectElement>('#set-limitless-purpleMode')!.value = this.settings.limitless.purpleMode;
    for (const { key, scale } of cloneRanges) {
      this.root.querySelector<HTMLInputElement>(`#set-clones-${key}`)!.value = String(this.settings.clones[key] * scale);
    }
    for (const { key } of cloneToggles) {
      this.root.querySelector<HTMLInputElement>(`#set-clones-${key}`)!.checked = this.settings.clones[key];
    }
    this.root.querySelector<HTMLSelectElement>('#set-clones-defaultReleaseBehavior')!.value = this.settings.clones.defaultReleaseBehavior;
    this.syncSettingsValuesDisplay(this.root);
  }

  private syncSettingsValuesDisplay(root: HTMLElement): void {
    for (const mode of restorationModes) {
      const values: Record<string, number | boolean> = { ...this.settings[mode] };
      for (const [key, , , , unit] of restorationSettings[mode].sliders) {
        const label = root.querySelector(`#val-${mode}-${key}`);
        if (label) label.textContent = `${values[key]}${unit}`;
      }
    }
    for (const { key, scale, unit } of phaseRanges) {
      root.querySelector(`#val-phase-${key}`)!.textContent = `${Math.round(this.settings.phase[key] * scale)}${unit}`;
    }
    const valSens = root.querySelector('#val-sens');
    const valFov = root.querySelector('#val-fov');
    const valDist = root.querySelector('#val-camdist');
    const valScale = root.querySelector('#val-scale');
    const valVol = root.querySelector('#val-vol');
    if (valSens) valSens.textContent = (this.settings.sensitivity * 1000).toFixed(1);
    if (valFov) valFov.textContent = `${this.settings.fov}°`;
    if (valDist) valDist.textContent = `${this.settings.cameraDistance.toFixed(1)}m`;
    if (valScale) valScale.textContent = `${Math.round(this.settings.renderScale * 100)}%`;
    if (valVol) valVol.textContent = `${Math.round(this.settings.volume * 100)}%`;

    const w = this.settings.world;
    const minOfDay = Math.floor(w.timeMinutes) % 1440;
    const valWTime = root.querySelector('#val-world-time');
    if (valWTime) valWTime.textContent = `${String(Math.floor(minOfDay / 60)).padStart(2, '0')}:${String(minOfDay % 60).padStart(2, '0')}`;
    const valWWind = root.querySelector('#val-world-wind');
    if (valWWind) valWWind.textContent = `${Math.round(w.windStrength * 100)}%`;
    const valWSun = root.querySelector('#val-world-sun');
    if (valWSun) valWSun.textContent = `${Math.round(w.sunlightMultiplier * 100)}%`;

    const ss = this.settings.superSpeed;
    const setTxt = (id: string, text: string) => {
      const el = root.querySelector(id);
      if (el) el.textContent = text;
    };
    setTxt('#val-ss-max', `${ss.maxSprintSpeed} m/s`);
    setTxt('#val-ss-scale', `${Math.round(ss.perceptionScale * 100)}%`);
    setTxt('#val-ss-pwalk', `${ss.perceptionWalkSpeed} m/s`);
    setTxt('#val-ss-dur', ss.perceptionDurationSec > 0 ? `${ss.perceptionDurationSec}s` : 'Off');
    setTxt('#val-ss-intensity', `${Math.round(ss.effectIntensity * 100)}%`);

    const tp = this.settings.teleport;
    setTxt('#val-tp-range', `${tp.range} m`);
    setTxt('#val-tp-cd', `${tp.cooldownSec.toFixed(2)} s`);
    setTxt('#val-tp-airdist', `${tp.defaultAirDistance} m`);
    setTxt('#val-tp-intensity', `${Math.round(tp.effectIntensity * 100)}%`);
    setTxt('#val-flight-destruction', `${Math.round(this.settings.flightDestruction * 100)}%`);
    setTxt('#val-tp-passengerMass', `${tp.passengerMaxMass} kg`);
    setTxt('#val-tp-passengerDimension', `${tp.passengerMaxDimension} m`);

    const sw = this.settings.swap;
    setTxt('#val-sw-range', `${sw.range} m`);
    setTxt('#val-sw-span', `${sw.pairSpan} m`);
    setTxt('#val-sw-cd', `${sw.cooldownSec.toFixed(2)} s`);
    setTxt('#val-sw-mass', `${sw.maxMass} kg`);
    setTxt('#val-sw-dim', `${sw.maxDimension.toFixed(1)} m`);
    setTxt('#val-sw-intensity', `${Math.round(sw.effectIntensity * 100)}%`);

    const tk = this.settings.telekinesis;
    for (const { key, scale, unit } of tkRanges) {
      const v = tk[key] * scale;
      const text = key === 'fieldRadius' ? `${v.toFixed(1)}${unit}` : `${Math.round(v)}${unit}`;
      setTxt(`#val-tk-${key}`, text);
    }
    const cl = this.settings.clones;
    for (const { key, scale, unit } of cloneRanges) {
      setTxt(`#val-clones-${key}`, `${Math.round(cl[key] * scale)}${unit}`);
    }
    const fire = this.settings.fire;
    for (const { key, scale, unit } of fireRanges) {
      setTxt(`#val-fire-${key}`, `${Math.round(fire[key] * scale)}${unit}`);
    }
    const air = this.settings.air;
    for (const { key, scale, unit } of airRanges) {
      const v = air[key] * scale;
      const text = key === 'vortexRadius' || key === 'vortexDuration' || key === 'hopImpulse' ? `${v.toFixed(1)}${unit}` : `${Math.round(v)}${unit}`;
      setTxt(`#val-air-${key}`, text);
    }
    const earth = this.settings.earth;
    for (const { key, scale, unit } of earthRanges) {
      const v = earth[key] * scale;
      const text = key === 'editRadius' || key === 'editHeight' ? `${v.toFixed(1)}${unit}` : `${Math.round(v)}${unit}`;
      setTxt(`#val-earth-${key}`, text);
    }
    const water = this.settings.water;
    for (const { key, scale, unit } of waterRanges) {
      const v = water[key] * scale;
      const text = key === 'maxReserve' ? `${v.toFixed(1)}${unit}` : `${Math.round(v)}${unit}`;
      setTxt(`#val-water-${key}`, text);
    }
    const portals = this.settings.portals;
    for (const { key, scale, unit } of portalsRanges) {
      const v = portals[key] * scale;
      const text = key === 'apertureWidth' || key === 'apertureHeight' ? `${v.toFixed(2)}${unit}` : key === 'freeDistance' ? `${v.toFixed(1)}${unit}` : `${Math.round(v)}${unit}`;
      setTxt(`#val-portals-${key}`, text);
    }
    const size = this.settings.size;
    for (const { key, scale, unit } of sizeRanges) {
      const v = size[key] * scale;
      const text =
        key === 'range' || key === 'effectIntensity'
          ? `${Math.round(v)}${unit}`
          : key === 'scaleRate'
            ? `${v.toFixed(1)}${unit}`
            : `${v.toFixed(2)}${unit}`;
      setTxt(`#val-size-${key}`, text);
    }
    const lightning = this.settings.lightning;
    for (const { key, scale, unit } of lightningRanges) {
      const v = lightning[key] * scale;
      const text =
        key === 'strikeRadius'
          ? `${v.toFixed(1)}${unit}`
          : key === 'debounceSec'
            ? `${(v / 100).toFixed(2)}${unit}`
            : `${Math.round(v)}${unit}`;
      setTxt(`#val-lightning-${key}`, text);
    }
    const explosion = this.settings.explosion;
    for (const { key, scale, unit } of explosionRanges) {
      const v = explosion[key] * scale;
      const text =
        key === 'timedDelaySec'
          ? v <= 0.1 ? 'Manual' : `${v.toFixed(1)}${unit}`
          : key === 'blastRadius'
            ? `${v.toFixed(1)}${unit}`
            : `${Math.round(v)}${unit}`;
      setTxt(`#val-explosion-${key}`, text);
    }
    for (const { key, unit } of LIMITLESS_RANGES) setTxt(`#val-limitless-${key}`, `${this.settings.limitless[key]}${unit}`);
  }

  private openSettings(returnTo: 'title' | 'pause' | 'archive'): void {
    this.settingsReturnTarget = returnTo;
    this.syncSettingsInputs();
    this.showMenu('settings');
  }

  private closeSettings(): void {
    this.showMenu(this.settingsReturnTarget);
  }

  public back(): void {
    if (this.menuScreen === 'settings') this.closeSettings();
    else if (this.menuScreen === 'character') this.showMenu(this.characterReturnTarget);
    else if (this.menuScreen === 'archive') this.showMenu(this.archiveReturnTarget);
    else if (this.menuScreen === 'confirm') this.showMenu(this.confirmReturn);
    else if (this.menuScreen === 'photo') { this.callbacks.onPhoto(false); this.showMenu('pause'); }
    else if (this.menuScreen === 'wheel' || this.menuScreen === 'sandbox' || this.menuScreen === 'lock') this.showMenu('pause');
    else if (this.menuScreen === 'pause') this.callbacks.onResume();
    else if (this.menuScreen === 'map') this.showMenu(this.mapReturn);
    else if (['world', 'spawn', 'npcs', 'foundation'].includes(this.menuScreen)) this.showMenu('sandbox');
  }

  private openMap(from: 'pause' | 'sandbox' | 'settings'): void {
    this.mapReturn = from;
    this.tools.showMap();
    this.showMenu('map');
  }

  public getWaypoint(): readonly [number, number] | null {
    return this.tools.waypoint;
  }

  public updateNpcStatus(snap: { total: number; active: number; downed: number; dead: number; hostile: number; reactive: boolean;
    maxCount: number; invulnerable: boolean; aggression: boolean; durability: number }): void {
    const line = this.toolRoot.querySelector('#npc-status-line');
    if (line) {
      line.textContent = `${snap.active} active · ${snap.downed} downed · ${snap.dead} dead · ${snap.hostile} hostile`;
    }
    const reactEl = this.toolRoot.querySelector<HTMLInputElement>('#npc-reactive');
    if (reactEl) reactEl.checked = snap.reactive;
    this.toolRoot.querySelector<HTMLInputElement>('#npc-invulnerable')!.checked = snap.invulnerable;
    this.toolRoot.querySelector<HTMLInputElement>('#npc-aggression')!.checked = snap.aggression;
    this.toolRoot.querySelector<HTMLSelectElement>('#npc-durability')!.value = String(snap.durability);
    const capEl = this.toolRoot.querySelector<HTMLInputElement>('#npc-cap');
    const capVal = this.toolRoot.querySelector('#npc-val-cap');
    if (capEl) capEl.value = String(snap.maxCount);
    if (capVal) capVal.textContent = String(snap.maxCount);
  }

  private showMenu(screen: MenuScreen): void {
    const previous = this.menuScreen;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.toolRoot.contains(focused)) this.previousFocus.set(previous, focused);
    this.menuScreen = screen;
    const panels: [MenuScreen, HTMLElement][] = [
      ['title', this.startOverlayEl], ['archive', this.archiveOverlayEl], ['character', this.characterOverlayEl],
      ['settings', this.settingsOverlayEl], ['pause', this.pauseOverlayEl],
    ];
    for (const id of ['sandbox','npcs','foundation','world','map','spawn','confirm','lock','wheel'] as const)
      panels.push([id, this.toolRoot.querySelector<HTMLElement>(`#${id}-overlay`)!]);
    panels.push(['photo',this.toolRoot.querySelector<HTMLElement>('#photo-help')!]);
    for (const [id, element] of panels) element.classList.toggle('hidden', id !== screen);
    const panel = panels.find(([id]) => id === screen)?.[1];
    panel?.setAttribute('role', screen === 'confirm' ? 'alertdialog' : 'dialog');
    panel?.setAttribute('aria-modal', screen === 'photo' ? 'false' : 'true');
    const last = this.previousFocus.get(screen);
    if (last && panel?.contains(last) && !last.matches(':disabled') && last.getClientRects().length) {
      last.focus({ preventScroll: true });
    } else panel?.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
    this.gameplayHudEl.classList.toggle('hidden', screen !== 'none');
    this.toolRoot.querySelector<HTMLElement>('#photo-grid')!.hidden = screen !== 'photo' ||
      this.toolRoot.querySelector('#photo-toggle-grid')!.getAttribute('aria-pressed') !== 'true';
    if (previous !== screen) {
      this.notices.clear();
      if (screen !== 'none') {
        window.clearTimeout(this.guidanceTimer);
        this.techniqueName.closest('.top-left-bar')?.classList.remove('recent-equip');
        this.switchHint.hidden = true;
      }
      else if (this.activeHudAbility && (previous === 'lock' || previous === 'title' ||
        previous === 'archive' || previous === 'wheel' || !this.seenHints.has(this.activeHudAbility))) {
        this.showAbilityGuidance(this.activeHudAbility);
      }
    }
    this.syncPreviewLoop();
  }

  private get previewReducedMotion(): boolean {
    return this.settings.reducedMotion || this.settings.reducedEffects || this.settings.reducedFlashes ||
      this.reducedMotionQuery.matches;
  }

  private drawPreviewFrame(elapsed: number): void {
    const { previewContext: ctx, previewCanvas: canvas, previewEntry: entry } = this;
    if (!ctx || !canvas || !entry) return;
    drawAbilityPreview(ctx, canvas.width, canvas.height, entry.id, entry.accentHex,
      elapsed, this.previewReducedMotion, this.previewTechniqueId);
  }

  private syncPreviewLoop(): void {
    cancelAnimationFrame(this.previewRaf);
    this.previewRaf = 0;
    if (this.menuScreen !== 'archive' || document.hidden) return;
    if (this.previewReducedMotion) {
      this.drawPreviewFrame(.55);
      return;
    }
    const step = (ts: number) => {
      if (this.menuScreen !== 'archive' || document.hidden) {
        this.previewRaf = 0;
        return;
      }
      this.drawPreviewFrame(Math.max(0, (ts - this.previewEpochMs) * .001));
      this.previewRaf = requestAnimationFrame(step);
    };
    this.previewRaf = requestAnimationFrame(step);
  }

  private matchTechniquePreview(abilityId: string, techName: string): string | undefined {
    const spec = getAbilityPreviewSpec(abilityId);
    if (!spec?.techniques?.length) return undefined;
    const lower = techName.toLowerCase();
    for (const opt of spec.techniques) {
      if (lower.includes(opt.id) || lower.includes(opt.label.toLowerCase())) return opt.id;
    }
    return undefined;
  }

  private abilityBindings(id: string): string {
    const meta = ABILITY_META[id];
    if (!meta || meta.controls.length === 0) return '';
    return meta.controls
      .map((row) => `<li><span class="bind-keys">${renderKeycaps(row.keys.map((key) => this.keys(key)))}</span><span class="bind-action">${this.keys(row.action)}</span></li>`)
      .join('');
  }

  private renderAbilityPreview(entry: AbilityCatalogEntry): void {
    this.archiveOverlayEl.style.setProperty('--ability-accent', entry.accentHex);
    this.enterButton.disabled = !entry.available;
    this.enterButton.textContent = entry.available
      ? (this.archiveReturnTarget === 'pause' ? 'Equip & Resume' : 'Equip & Play')
      : 'Planned';
    this.archiveOverlayEl.querySelector<HTMLButtonElement>('#btn-archive-settings')!.hidden =
      !['flight','clones','super-speed','teleport','swap','intangibility','telekinesis','fire','air','earth','water','portals','size','lightning','explosion','time','matter','limitless'].includes(entry.id);
    this.updateArchiveLoadout(entry);

    const spec = getAbilityPreviewSpec(entry.id);
    this.previewTechniqueId = spec?.techniques?.[0]?.id;
    this.previewEpochMs = performance.now();

    const meta = ABILITY_META[entry.id];
    const controlsHtml = this.abilityBindings(entry.id);
    const techniquesHtml = meta?.techniques.map((tech) => {
      const previewMatch = this.matchTechniquePreview(entry.id, tech.name);
      return `
      <div class="archive-tech-card ${previewMatch ? 'has-preview' : ''}" ${previewMatch ? `data-preview-tech="${previewMatch}" tabindex="0"` : ''}>
        <div class="archive-tech-top">
          <strong>${tech.name}</strong>
          <span class="archive-tech-input">${renderKeycaps(tech.input.map((key) => this.keys(key)))}</span>
        </div>
        <p>${this.keys(tech.summary)}</p>
      </div>`;
    }).join('') ?? '';

    const stageTabsHtml = spec?.techniques?.length
      ? `<div class="archive-preview-tabs">${spec.techniques.map((opt) =>
          `<button type="button" class="archive-preview-tab" data-stage-tech="${opt.id}" aria-pressed="${opt.id === this.previewTechniqueId}">${opt.label}</button>`
        ).join('')}</div>`
      : '';

    this.galleryPreviewEl.innerHTML = `
      <div class="archive-detail-head">
        <div class="archive-emblem">${abilityGlyph(entry.id)}</div>
        <div class="archive-title-block">
          <div class="archive-meta-row">
            ${entry.available ? '' : '<span class="archive-status-pill planned">Planned</span>'}
          </div>
          <h2>${entry.name}</h2>
          <p class="archive-overview">${meta?.overview ?? entry.summary}</p>
        </div>
      </div>

      <div class="archive-detail-columns">
        <div class="archive-col-left">
          <div class="archive-preview-stage">
            <canvas id="ability-preview-canvas" width="460" height="172" aria-hidden="true"></canvas>
            ${stageTabsHtml ? `<div class="archive-stage-caption">${stageTabsHtml}</div>` : ''}

          </div>
          ${controlsHtml ? `<details class="archive-reference"><summary>Controls &amp; field notes</summary>
            <ul class="archive-controls">${controlsHtml}</ul>
            ${meta?.interactionTip ? `<p>${this.keys(meta.interactionTip)}</p>` : ''}
          </details>` : ''}
        </div>

        <div class="archive-col-right">
          ${techniquesHtml ? `<div class="archive-section-label">Techniques</div><div class="archive-tech-list">${techniquesHtml}</div>` : ''}
          ${!controlsHtml && !techniquesHtml ? `<p class="archive-detail-note">${entry.details.replace(/^Planned:\s*/i, '')}</p>` : ''}
        </div>
      </div>
    `;

    const setTech = (techId: string) => {
      if (this.previewTechniqueId === techId) return;
      this.previewTechniqueId = techId;
      this.previewEpochMs = performance.now();
      if (this.previewReducedMotion) this.drawPreviewFrame(.55);
      this.galleryPreviewEl.querySelectorAll<HTMLButtonElement>('[data-stage-tech]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.stageTech === techId));
      });
    };

    this.galleryPreviewEl.querySelectorAll<HTMLButtonElement>('[data-stage-tech]').forEach((b) => {
      b.addEventListener('click', () => setTech(b.dataset.stageTech!));
    });
    this.galleryPreviewEl.querySelectorAll<HTMLElement>('[data-preview-tech]').forEach((card) => {
      const tid = card.dataset.previewTech!;
      card.addEventListener('mouseenter', () => setTech(tid));
      card.addEventListener('focus', () => setTech(tid));
    });

    this.previewCanvas = this.galleryPreviewEl.querySelector<HTMLCanvasElement>('#ability-preview-canvas') ?? undefined;
    this.previewContext = this.previewCanvas?.getContext('2d');
    this.previewEntry = entry;
    if (this.menuScreen === 'archive') this.drawPreviewFrame(this.previewReducedMotion ? .55 : .05);
  }

  private filterAbilities(): void {
    const query = this.toolRoot.querySelector<HTMLInputElement>('#ability-search')!.value.trim().toLowerCase();
    const filter = this.toolRoot.querySelector<HTMLSelectElement>('#ability-filter')!.value;
    let total = 0;
    for (const section of this.toolRoot.querySelectorAll<HTMLElement>('.archive-section')) {
      let count = 0;
      for (const button of section.querySelectorAll<HTMLButtonElement>('[data-ability-id]')) {
        const entry = ABILITY_CATALOG.find((candidate) => candidate.id === button.dataset.abilityId)!;
        const id = entry.id as ActiveAbility;
        const matchesFilter = filter === 'all' || filter === section.dataset.category ||
          (filter === 'favorites' && this.abilityLoadout.favorites.includes(id)) ||
          (filter === 'recent' && this.abilityLoadout.recent.includes(id));
        const matchesQuery = !query || (entry.name + ' ' + entry.summary).toLowerCase().includes(query);
        button.hidden = !matchesFilter || !matchesQuery;
        if (!button.hidden) count++;
      }
      section.hidden = !count;
      total += count;
    }
    this.toolRoot.querySelector<HTMLElement>('#ability-empty')!.hidden = !!total;
  }

  private updateArchiveLoadout(entry: AbilityCatalogEntry): void {
    const id = entry.id as ActiveAbility;
    const favorite = this.abilityLoadout.favorites.includes(id);
    const button = this.toolRoot.querySelector<HTMLButtonElement>('#ability-favorite')!;
    button.textContent = favorite ? '★ Favorited' : '☆ Favorite';
    button.setAttribute('aria-pressed', String(favorite));
    const slot = this.abilityLoadout.slots.indexOf(id);
    const select = this.toolRoot.querySelector<HTMLSelectElement>('#ability-slot')!;
    select.options[0].text = slot < 0 ? 'Unassigned' : 'Clear slot';
    select.value = slot < 0 ? 'none' : String(slot);
    this.toolRoot.querySelector<HTMLElement>('#archive-loadout')!.hidden = !entry.available;
  }

  public get quickWheelOpen(): boolean { return this.menuScreen === 'wheel'; }

  public showQuickWheel(): void {
    this.toolRoot.querySelector('#wheel-items')!.innerHTML = this.abilityLoadout.wheelItems(this.settings.ability);
    this.showMenu('wheel');
  }

  public useQuickSlot(index: number): void {
    const id = this.abilityLoadout.slots[index];
    if (id) {
      this.callbacks.onInterfaceActivate(false);
      this.callbacks.onEnterValley(id);
    } else this.showSessionNotice('Assign this quick slot in the ability library.');
  }

  public clearCarryUi(): void {
    this.carryPromptKey = '';
    if (this.carryPromptEl) {
      this.carryPromptEl.classList.add('hidden');
      this.carryPromptEl.textContent = '';
    }
    if (this.carryChargeTrackEl) {
      this.carryChargeTrackEl.classList.add('hidden');
      this.carryChargeFillEl.style.transform = 'scaleX(0)';
    }
  }

  public setSelectedAbility(ability: ActiveAbility): void {
    this.settings.ability = ability;
    this.abilityLoadout.record(ability);
    this.filterAbilities();
    this.updateLoadout();
  }

  public setAbility(ability: ActiveAbility): void {
    const flight = ability === 'flight';
    const speed = ability === 'super-speed';
    const teleport = ability === 'teleport';
    const swap = ability === 'swap';
    const spectral = ability === 'intangibility';
    const part2 = ability === 'telekinesis' || ability === 'fire' || ability === 'air' || ability === 'earth' || ability === 'water' || ability === 'portals' || ability === 'size' || ability === 'lightning' || ability === 'explosion' || ability === 'time' || ability === 'matter' || ability === 'limitless' || ability === 'clones';
    this.gameplayHudEl.classList.toggle('spectral-hud', spectral);
    this.gameplayHudEl.classList.toggle('flight-hud', flight);
    this.gameplayHudEl.classList.toggle('speed-hud', speed);
    this.gameplayHudEl.classList.toggle('teleport-hud', teleport);
    this.gameplayHudEl.classList.toggle('swap-hud', swap);
    this.gameplayHudEl.classList.toggle('part2-hud', part2);
    this.gameplayHudEl.dataset.part2 = part2 ? ability : '';
    const entry = ABILITY_CATALOG.find((item) => item.id === ability)!;
    this.techniqueName.textContent = entry.name;
    this.gameplayHudEl.style.setProperty('--ability-accent', entry.accentHex);
    if (part2) {
      this.part2HintsEl.innerHTML =
        ability === 'telekinesis'
          ? '<div><kbd>Tap Q</kbd> Grip / Release &bull; <kbd>Hold Q</kbd> Multi-Select &bull; <kbd>X</kbd> Direct / Field</div><div><kbd>Alt+X</kbd> Formation &bull; <kbd>Alt+RMB</kbd> Slam &bull; <kbd>Wheel</kbd> Distance</div>'
          : ability === 'fire'
            ? '<div><kbd>Alt+LMB</kbd> Sustain Form &bull; <kbd>Alt+Wheel</kbd> Select Form</div><div><kbd>LMB</kbd> Jab / Stream &bull; <kbd>RMB</kbd> Arc &bull; <kbd>Hold Q</kbd> Wave &bull; <kbd>X</kbd> Extinguish</div>'
            : ability === 'air'
              ? '<div><kbd>Tap LMB</kbd> Palm Gust &bull; <kbd>Hold LMB</kbd> Wind &bull; <kbd>Hold RMB</kbd> Air Shield</div><div><kbd>Hold Q</kbd> Cyclone &bull; <kbd>X</kbd> Air Burst Hop &bull; <kbd>E</kbd> Carry / Place</div>'
              : ability === 'earth'
                ? '<div><kbd>Q</kbd> Construction &bull; <kbd>Hold RMB</kbd> Draw / Raise Wall &bull; <kbd>X</kbd> Form</div><div><kbd>Alt+Wheel</kbd> Height &bull; <kbd>Alt+Q</kbd> Sculpt &bull; <kbd>LMB</kbd> Shot / Boulder</div>'
                : ability === 'portals'
                  ? '<div><kbd>LMB</kbd> Portal A &bull; <kbd>RMB</kbd> Portal B (Hold preview) &bull; <kbd>Q</kbd> Surface / Free &bull; <kbd>X</kbd> Close</div><div><kbd>Wheel</kbd> Distance &bull; <kbd>[ ]</kbd> Size &bull; <kbd>Alt+Mouse</kbd> Tilt &bull; <kbd>E</kbd> Carry / Place</div>'
                  : ability === 'size'
                    ? '<div><kbd>LMB</kbd> Grow &bull; <kbd>RMB</kbd> Shrink &bull; <kbd>Q</kbd> Object / Self &bull; <kbd>X</kbd> Restore 1&times;</div><div><kbd>[ ]</kbd> / <kbd>Alt+Wheel</kbd> Step &bull; <kbd>E</kbd> Carry / Place</div>'
                    : ability === 'lightning'
                      ? '<div><kbd>Tap LMB</kbd> Bolt &bull; <kbd>Hold LMB</kbd> Continuous Arc &bull; <kbd>RMB</kbd> Chain Lightning</div><div><kbd>Hold/Release Q</kbd> Sky Strike &bull; <kbd>X</kbd> Electrical Pulse &bull; <kbd>E</kbd> Carry / Place</div>'
                      : ability === 'explosion'
                        ? '<div><kbd>Tap LMB</kbd> Point Burst &bull; <kbd>Hold LMB</kbd> Charged Blast &bull; <kbd>RMB</kbd> Directional Blast</div><div><kbd>Q</kbd> Place Charge &bull; <kbd>X / Shift+X</kbd> Detonate / Clear &bull; <kbd>Alt+Q</kbd> Airburst</div>'
                        : ability === 'time'
                          ? '<div><kbd>Q</kbd> Stop / Resume &bull; <kbd>LMB</kbd> Freeze / Thaw &bull; <kbd>Hold RMB</kbd> Global Rewind</div><div><kbd>Alt+X</kbd> Personal Rewind &bull; <kbd>Shift+X</kbd> Object Rewind &bull; <kbd>Wheel</kbd> Scrub</div>'
                          : ability === 'matter'
                            ? '<div><kbd>X</kbd> Mode &bull; <kbd>Alt+Wheel</kbd> Technique &bull; <kbd>LMB</kbd> Apply</div><div><kbd>Q</kbd> Area / Cast &bull; <kbd>RMB</kbd> Cancel</div>'
                            : ability === 'limitless'
                              ? '<div><kbd>Q / 1–3</kbd> Technique &bull; <kbd>Alt+Wheel</kbd> Output &bull; <kbd>LMB</kbd> Cast / Charge</div><div><kbd>X</kbd> Infinity &bull; <kbd>RMB</kbd> Cancel &bull; <kbd>E</kbd> Carry</div>'
                              : ability === 'clones'
                                ? '<div><kbd>Tap Q</kbd> Manifest &bull; <kbd>Hold Q</kbd> Group &bull; <kbd>N</kbd> Network &bull; <kbd>1–6</kbd> Select</div><div><kbd>H</kbd> Inhabit &bull; <kbd>X</kbd> Exchange &bull; <kbd>O</kbd> Observe &bull; <kbd>Z</kbd> Prev Body</div>'
                                : '<div><kbd>Alt+LMB</kbd> Sustain Form &bull; <kbd>Alt+Wheel</kbd> Select Form</div><div><kbd>Hold Q</kbd> Draw Water &bull; <kbd>LMB</kbd> Whip / Jet &bull; <kbd>RMB</kbd> Wave &bull; <kbd>X</kbd> Freeze / Thaw</div>';
    }
    this.toolRoot.querySelector('#hud-glyph')!.innerHTML = abilityGlyph(ability);
    this.canvasEl.classList.remove('in-focus');
    this.focusVignetteEl.classList.remove('active');
    this.focusOverlayEl.classList.remove('active');
    this.focusOverlayEl.setAttribute('aria-hidden', 'true');
    this.crosshairEl.classList.remove('dimmed');
    this.notices.clear();
    this.updateAction('');
    this.lastOutput = '';
    this.cloneRosterKey = '';
    if (this.activeHudAbility !== ability) {
      this.activeHudAbility = ability;
      if (this.menuScreen === 'none') this.showAbilityGuidance(ability);
    }
    this.teleportReticlePillEl.classList.add('hidden');
    this.teleportReticleSubEl.classList.add('hidden');
    this.swapReticlePillEl.classList.add('hidden');
    this.swapPairPillEl.classList.add('hidden');
    this.swapReticleSubEl.classList.add('hidden');
    this.part2ReticlePillEl.classList.add('hidden');
    this.part2ReticleSubEl.classList.add('hidden');
    this.showAbilityControls();
    this.part2Panel.dataset.state = '';
    this.part2GaugeEl.style.left = '';
    this.part2GaugeEl.style.width = '';
    this.part2GaugeEl.style.background = '';
    this.part2GaugeEl.style.boxShadow = '';
    this.part2GaugeEl.style.transformOrigin = 'left';
    this.part2GaugeEl.style.transform = '';
    this.clearCarryUi();
  }

  public updateTelekinesis(
    now: number,
    realDt: number,
    tk: TelekinesisHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    const modeTitle =
      tk.mode === 'field'
        ? tk.fieldPolarity === 'repel'
          ? 'Field · Repel'
          : tk.fieldPolarity === 'attract'
            ? 'Field · Attract'
            : 'Kinetic Field'
        : tk.chargingThrow
          ? 'Charging Throw'
          : tk.heldCount > 0
            ? tk.strain > 0.45
              ? 'Holding · Strain'
              : 'Holding'
            : tk.multiSelecting
              ? 'Multi-Select'
              : 'Direct Grip';

    this.updatePart2Instrument({
      phase: modeTitle,
      readoutVal: tk.mode === 'field' ? `${tk.fieldRadius.toFixed(1)}` : `${tk.heldCount}/${tk.maxTargets}`,
      readoutUnit: tk.mode === 'field' ? 'm radius' : 'held',
      gaugeFrac: tk.chargingThrow ? tk.throwCharge : Math.min(1, tk.totalMass / Math.max(1, tk.maxTotalMass)),
      metaLeft: `Mass ${Math.round(tk.totalMass)} / ${tk.maxTotalMass}`,
      metaRight: tk.mode === 'direct' ? `${tk.focusDistance.toFixed(1)} m focus` : 'X Direct Mode',
      reticleLabel: tk.reticleLabel,
      reticleTone: tk.reticleTone,
      reticleSub: tk.reticleSub,
    });
    this.showAbilityControls(tk.heldCount > 0 ? aimedHudControls.grip : undefined);
    this.updateAction(tk.chargingThrow ? 'Throw' : tk.multiSelecting ? 'Select objects' :
      tk.heldCount > 0 ? 'Telekinetic grip' : tk.fieldPolarity ? modeTitle : '',
    tk.heldCount > 0 ? `${tk.heldCount} held` : '', tk.chargingThrow ? tk.throwCharge : undefined);
    this.updateCarryHud(carry, tk.heldCount > 0 || tk.mode === 'field' || tk.multiSelecting, 'Z/X');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `TK MODE: ${tk.mode.toUpperCase()} (${tk.heldCount}/${tk.maxTargets})`,
      `MASS: ${tk.totalMass.toFixed(1)} / ${tk.maxTotalMass} | FOCUS: ${tk.focusDistance.toFixed(1)}m`,
      `STRAIN: ${(tk.strain * 100).toFixed(0)}% | FIELD: ${tk.fieldPolarity}`,
    ]);
  }

  public updateFire(
    now: number,
    realDt: number,
    f: FireHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    this.updatePart2Instrument({
      phase: f.phase,
      readoutVal: `${f.burningEntities + f.burningCells}`,
      readoutUnit: 'burning',
      gaugeFrac: f.chargingWave ? f.waveCharge : f.streaming ? 1 : Math.min(1, (f.burningEntities + f.burningCells) / 16),
      metaLeft: `Entities ${f.burningEntities} · Grid ${f.burningCells}`,
      metaRight: f.blueFlame ? 'Blue Flame' : 'Amber Flame',
      reticleLabel: f.reticleLabel,
      reticleTone: f.reticleTone,
      reticleSub: f.reticleSub,
    });
    const changingForm = this.showChangedSelection(f.formLabel, now);
    this.showAbilityControls(f.chargingWave ? aimedHudControls.fireWave : f.channeling || changingForm ? aimedHudControls.fireForm : undefined);
    this.updateAction(f.chargingWave ? 'Fire Wave' : f.streaming || f.channeling ? f.phase :
      changingForm ? f.formLabel : '', '',
      f.chargingWave ? f.waveCharge : undefined);
    this.updateCarryHud(carry, f.streaming || f.chargingWave, 'Z/X');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `FIRE: ${f.phase.toUpperCase()}`,
      `BURNING: ${f.burningEntities} ENTITIES | ${f.burningCells} CELLS`,
    ]);
  }

  public updateAir(
    now: number,
    realDt: number,
    a: AirHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    this.updatePart2Instrument({
      phase: a.phase,
      readoutVal: a.cycloneRemaining > 0 ? a.cycloneRemaining.toFixed(1) : a.hopCooldown > 0 ? a.hopCooldown.toFixed(1) : 'Ready',
      readoutUnit: a.cycloneRemaining > 0 ? 's vortex' : a.hopCooldown > 0 ? 's hop' : '',
      gaugeFrac: a.cycloneRemaining > 0 ? Math.min(1, a.cycloneRemaining / 4) : a.windActive || a.shieldActive ? 1 : 0,
      metaLeft: a.shieldActive ? 'Shield Active' : a.windActive ? 'Flow Channeling' : 'X Air Hop',
      metaRight: 'Q Cyclone',
      reticleLabel: a.reticleLabel,
      reticleTone: a.reticleTone,
      reticleSub: a.reticleSub,
    });
    this.showAbilityControls(a.aimingCyclone ? aimedHudControls.cyclone : undefined);
    this.updateAction(a.aimingCyclone ? 'Aim Cyclone' : a.shieldActive ? 'Air Shield' : '');
    this.updateCarryHud(carry, a.windActive || a.shieldActive || a.aimingCyclone, 'Z/X');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `AIR: ${a.phase.toUpperCase()}`,
      `VORTEX: ${a.cycloneRemaining.toFixed(1)}s | HOP CD: ${a.hopCooldown.toFixed(2)}s`,
    ]);
  }

  public updateEarth(
    now: number,
    realDt: number,
    e: EarthHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    this.updatePart2Instrument({
      phase: e.phase,
      readoutVal: `${(e.building ? this.settings.earth.constructionWidth : e.editRadius).toFixed(1)}`,
      readoutUnit: e.building ? 'm width' : 'm radius',
      gaugeFrac: e.holdingBoulder || e.aimingTerrain || e.aimingWall ? 1 : 0.35,
      metaLeft: e.building ? 'X Change form' : e.craterMode ? 'Alt+Q Crater' : e.editRadius <= 2.2 ? 'Alt+Q Pillar' : 'Alt+Q Ridge',
      metaRight: e.terrainEditEnabled ? 'Terrain Live' : 'Props Only',
      reticleLabel: e.reticleLabel,
      reticleTone: e.reticleTone,
      reticleSub: e.reticleSub,
    });
    this.showAbilityControls(e.building ? aimedHudControls.construction : undefined);
    this.updateAction(e.building || e.holdingBoulder || e.aimingTerrain || e.aimingWall ? e.phase : '');
    this.updateCarryHud(carry, e.holdingBoulder || e.aimingTerrain || e.aimingWall, 'Z/X');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `EARTH: ${e.phase.toUpperCase()}`,
      `RADIUS: ${e.editRadius.toFixed(1)}m | HEIGHT: ${e.editHeight.toFixed(1)}m`,
    ]);
  }

  public updateWater(
    now: number,
    realDt: number,
    w: WaterHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    const reticleLabel = w.canThaw
      ? 'X · Thaw ice'
      : w.canDraw && w.heldVolume < w.maxReserve - 0.1
        ? `Q · Draw water`
        : w.canFreeze
          ? 'X · Freeze water'
          : '';
    const reticleSub = w.frozenCount > 0 ? `Ice slabs: ${w.frozenCount}` : w.pooledVolume > 0.05 ? `Pooled: ${w.pooledVolume.toFixed(2)} m³` : '';
    const reticleTone = w.feedbackTone === 'warn' ? 'warn' : w.canDraw || w.canFreeze || w.canThaw ? 'ready' : '';
    this.updatePart2Instrument({
      phase: w.modeLabel,
      readoutVal: w.heldVolume.toFixed(2),
      readoutUnit: `/ ${w.maxReserve.toFixed(1)} m³`,
      gaugeFrac: w.reserveRatio,
      metaLeft: w.canThaw ? 'X Thaw Ice' : w.canFreeze ? 'X Freeze' : 'Q Draw Source',
      metaRight: `${w.sourceLabel}${w.activeWaveCount > 0 ? ` · ${w.activeWaveCount} Wave` : ''}`,
      reticleLabel,
      reticleTone,
      reticleSub,
    });
    this.updateCarryHud(carry, w.modeLabel === 'WATER JET' || w.modeLabel === 'WAVE AIM', 'Z/X');
    const changingForm = this.showChangedSelection(w.formLabel, now);
    this.showAbilityControls(w.canThaw ? aimedHudControls.thaw : w.canFreeze ? aimedHudControls.freeze : undefined);
    const showReserve = w.heldVolume > .01 || w.canDraw;
    this.updateAction(changingForm ? w.formLabel : showReserve ? 'Water reserve' : '',
      '', showReserve ? w.reserveRatio : undefined);
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `WATER: ${w.modeLabel} | SRC: ${w.sourceLabel}`,
      `RESERVE: ${w.heldVolume.toFixed(2)}/${w.maxReserve.toFixed(1)}m³ | POOL: ${w.pooledVolume.toFixed(2)}m³ | ICE: ${w.frozenCount}`,
    ]);
  }

  public updatePortals(
    now: number,
    realDt: number,
    p: PortalHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    const status = p.linked
      ? 'Pair Linked'
      : p.portalAOpen || p.portalBOpen
        ? `${p.portalAOpen ? 'A' : 'B'} Open · Place ${p.portalAOpen ? 'B' : 'A'}`
        : 'Ready';
    const countLabel = `${Number(p.portalAOpen) + Number(p.portalBOpen)}/2`;
    this.updatePart2Instrument({
      phase: status,
      readoutVal: countLabel,
      readoutUnit: p.placementMode === 'surface' ? 'Surface' : 'Free',
      gaugeFrac: p.linked ? 1 : p.portalAOpen || p.portalBOpen ? 0.5 : 0,
      metaLeft: `Aperture ${(p.apertureWidth * 2).toFixed(1)}×${(p.apertureHeight * 2).toFixed(1)}m`,
      metaRight: p.momentumMode === 'fling' ? 'Real Fling' : 'Stabilized',
      reticleLabel: p.reticleLabel,
      reticleTone: p.reticleTone,
      reticleSub: p.reticleSub,
    });
    const aperture = `${(p.apertureWidth * 2).toFixed(1)} × ${(p.apertureHeight * 2).toFixed(1)} m`;
    const portalPlacement = p.placementMode === 'surface' ? 'Surface portal' : 'Free portal';
    const adjusting = this.showChangedSelection(`${portalPlacement} · ${aperture}`, now);
    this.updateAction(p.previewActive || adjusting ? portalPlacement : p.linked ? 'Portals linked' :
      p.portalAOpen ? 'Place portal B' : p.portalBOpen ? 'Place portal A' : '',
    adjusting ? aperture : '');
    this.updateCarryHud(carry, p.previewActive, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `PORTALS: ${status.toUpperCase()} (${p.placementMode.toUpperCase()})`,
      `A: ${p.portalAOpen ? 'OPEN' : '—'} | B: ${p.portalBOpen ? 'OPEN' : '—'} | DIST: ${p.freeDistance.toFixed(1)}m`,
    ]);
  }

  public updateLightning(
    now: number,
    realDt: number,
    l: LightningHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    this.updatePart2Instrument({
      phase: l.phase,
      readoutVal: `${l.chargedCount}`,
      readoutUnit: 'charged',
      gaugeFrac: l.continuousActive ? 1 : l.skyAiming ? 0.75 : Math.min(1, l.chargedCount / 8),
      metaLeft: l.lastChainHops > 0 ? `Last Chain ${l.lastChainHops} hops` : 'RMB Chain · Q Sky',
      metaRight: 'X Pulse Discharge',
      reticleLabel: l.reticleLabel,
      reticleTone: l.reticleTone,
      reticleSub: l.reticleSub,
    });
    this.showAbilityControls(l.skyAiming ? aimedHudControls.skyStrike : undefined);
    this.updateAction(l.skyAiming ? 'Aim Sky Strike' : l.continuousActive ? 'Lightning arc' : '');
    this.updateCarryHud(carry, l.continuousActive || l.skyAiming, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `LIGHTNING: ${l.phase.toUpperCase()} | CHARGED: ${l.chargedCount}`,
      `LAST CHAIN HOPS: ${l.lastChainHops} | SKY: ${l.skyAiming ? (l.skyValid ? 'CLEAR' : 'BLOCKED') : 'IDLE'}`,
    ]);
  }

  public updateExplosion(
    now: number,
    realDt: number,
    e: ExplosionHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    this.updatePart2Instrument({
      phase: e.phase,
      readoutVal: `${e.chargeCount}/${e.maxCharges}`,
      readoutUnit: 'charges',
      gaugeFrac: e.chargingBlast ? e.chargeFrac : e.chargeCount / e.maxCharges,
      metaLeft: e.airburstMode ? `Airburst · ${e.airburstDistance}m` : `Radius ${e.currentRadius.toFixed(1)}m`,
      metaRight: 'X Detonate · Shift+X Clear',
      reticleLabel: e.reticleLabel,
      reticleTone: e.reticleTone,
      reticleSub: e.reticleSub,
    });
    this.showAbilityControls(e.chargingBlast ? aimedHudControls.blast : undefined);
    this.updateAction(e.chargingBlast ? 'Charged Blast' : e.placingCharge ? 'Place charge' :
      e.chargeCount ? `${e.chargeCount} placed` : e.airburstMode ? 'Airburst' : '',
    e.chargeCount && !e.chargingBlast ? 'X · Detonate' : '',
    e.chargingBlast ? e.chargeFrac : undefined);
    this.updateCarryHud(carry, e.chargingBlast || e.placingCharge, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `EXPLOSION: ${e.phase.toUpperCase()} | CHARGES: ${e.chargeCount}/${e.maxCharges}`,
      `RADIUS: ${e.currentRadius.toFixed(1)}m | AIRBURST: ${e.airburstMode ? e.airburstDistance + 'm' : 'OFF'}`,
    ]);
  }

  public openCloneNetwork(snap: CloneNetworkHudSnapshot): void {
    this.cloneNetworkOpen = true;
    this.cloneNetworkModalEl.hidden = false;
    this.cloneMenuKey = '';
    this.renderCloneNetworkModal(snap);
    this.toolRoot.querySelector<HTMLButtonElement>('#btn-clone-net-close')?.focus({ preventScroll: true });
  }

  public closeCloneNetwork(): void {
    this.cloneNetworkOpen = false;
    this.cloneNetworkModalEl.hidden = true;
  }

  private renderCloneNetworkModal(snap: CloneNetworkHudSnapshot): void {
    const journalLast = snap.journal.at(-1);
    const key = JSON.stringify([snap.selectedBodyId, journalLast,
      snap.clones.map((c) => [c.id, c.status, c.intent, c.isReserve, Math.ceil(c.hp), Math.round(c.distanceToActive)]),
    ]);
    if (key === this.cloneMenuKey) return;
    this.cloneMenuKey = key;
    const rowsEl = this.root.querySelector('#clone-network-rows');
    if (!rowsEl) return;
    const focus = document.activeElement instanceof HTMLElement && rowsEl.contains(document.activeElement)
      ? { id: document.activeElement.dataset.cloneId, action: document.activeElement.dataset.cloneAct } : undefined;
    if (snap.clones.length === 0) {
      rowsEl.innerHTML = '<div style="opacity:.7;padding:12px 0;text-align:center;">No inactive clones in the network. Manifest a clone with Q or Manifest one.</div>';
      return;
    }
    const intents: CloneIntent[] = ['idle', 'follow', 'wander', 'patrol', 'guard', 'explore', 'investigate', 'stand', 'sync'];
    rowsEl.innerHTML = snap.clones.map((c) => {
      const selected = c.id === snap.selectedBodyId;
      const isDormant = c.status === 'dormant';
      const isDowned = c.status === 'downed';
      return `
        <div class="clone-network-row ${selected ? 'selected' : ''}">
          <div class="clone-network-info">
            <strong>${c.label}${c.isReserve ? ' ★' : ''}</strong>
            <span>${c.status === 'dormant' ? 'Sleeping' : c.status === 'downed' ? 'Defeated' : 'Awake'}</span>
            <span>${Math.ceil(c.hp)} / ${Math.ceil(c.maxHp)} HP</span>
            <span>${Math.round(c.distanceToActive)} m</span>
            <select class="clone-intent-select" data-clone-intent data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>
              ${intents.map((it) => `<option value="${it}" ${c.intent === it ? 'selected' : ''}>${it}</option>`).join('')}
            </select>
          </div>
          <div class="clone-network-actions">
            <button type="button" class="clone-btn primary" data-clone-act="inhabit" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>Inhabit</button>
            <button type="button" class="clone-btn" data-clone-act="exchange" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>Exchange</button>
            <button type="button" class="clone-btn" data-clone-act="observe" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>Observe</button>
            <button type="button" class="clone-btn" data-clone-act="${isDormant ? 'awaken' : 'sleep'}" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>${isDormant ? 'Awaken' : 'Sleep'}</button>
            <button type="button" class="clone-btn" data-clone-act="sync" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>${c.intent === 'sync' ? 'Unsync' : 'Sync'}</button>
            <button type="button" class="clone-btn" data-clone-act="recall" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>Recall</button>
            <button type="button" class="clone-btn" data-clone-act="reserve" data-clone-id="${c.id}" ${isDowned ? 'disabled' : ''}>${c.isReserve ? 'Reserve set' : 'Set reserve'}</button>
            <button type="button" class="clone-btn danger" data-clone-act="rejoin" data-clone-id="${c.id}">Rejoin</button>
          </div>
        </div>
      `;
    }).join('') + (snap.journal.length ? `
      <div style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(120,155,180,0.2);font-size:11px;color:#9bb8cc;">
        <strong>Recent activity</strong>
        <div style="display:grid;gap:2px;margin-top:4px;opacity:.85;">
          ${snap.journal.map((j) => `<div>[${j.timeSec.toFixed(0)}s] <strong>${j.label}</strong>: ${j.event}</div>`).join('')}
        </div>
      </div>
    ` : '');
    if (focus?.id) {
      const next = [...rowsEl.querySelectorAll<HTMLElement>('[data-clone-id]')].find((control) =>
        control.dataset.cloneId === focus.id && control.dataset.cloneAct === focus.action && !control.matches(':disabled'));
      (next ?? this.toolRoot.querySelector<HTMLElement>('#btn-clone-net-close'))?.focus({ preventScroll: true });
    }
  }

  public updateCloneRosterOverlay(snap: CloneNetworkHudSnapshot, showWhenEmpty: boolean): void {
    const hasClones = snap.clones.length > 0;
    this.cloneRosterEl.hidden = !this.detailedHud || (!hasClones && !showWhenEmpty);
    const key = this.cloneRosterEl.hidden ? '' : JSON.stringify([
      snap.activeBodyLabel, snap.activeBodyHp, snap.activeBodyMaxHp, snap.selectedBodyId, snap.observedBodyId,
      snap.clones.map((c) => [c.id, c.status, c.intent, c.hp, c.isReserve, Math.round(c.distanceToActive)]),
    ]);
    if (key && key !== this.cloneRosterKey) {
      const dormantCount = snap.clones.filter((c) => c.status === 'dormant').length;
      this.cloneRosterEl.innerHTML = `
        <div class="clone-roster-head">
          <span>Network (${snap.clones.length + 1})</span>
          <span>${dormantCount > 0 ? `${dormantCount} dormant` : 'N · Manage'}</span>
        </div>
        <div class="clone-active-row">
          <span>● ${snap.activeBodyLabel}</span>
          <span>HP ${snap.activeBodyHp}/${snap.activeBodyMaxHp}</span>
        </div>
        <div class="clone-roster-list">
          ${snap.clones.map((c, idx) => {
            const sel = c.id === snap.selectedBodyId ? 'selected' : '';
            const cls = c.status === 'dormant' ? 'dormant' : c.status === 'downed' ? 'downed' : '';
            const obs = snap.observing && c.id === snap.observedBodyId ? ' · Observed' : '';
            const pct = Math.max(0, Math.min(100, Math.round((c.hp / Math.max(1, c.maxHp)) * 100)));
            return `
              <div class="clone-roster-item ${sel} ${cls}">
                <span class="clone-idx">${idx + 1}</span>
                <span>${c.label}${c.isReserve ? ' ★' : ''}${obs} <span class="clone-meta">${c.status === 'dormant' ? 'sleep' : c.intent}</span></span>
                <span class="clone-meta">${c.distanceToActive.toFixed(0)}m</span>
                <div class="clone-hp-bar"><div class="clone-hp-fill" style="width:${pct}%"></div></div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    this.cloneRosterKey = key;
    if (snap.observing && snap.observedBodyId !== null) {
      const obs = snap.clones.find((c) => c.id === snap.observedBodyId);
      this.cloneObserveBannerEl.hidden = false;
      updateText(this.cloneObserveBannerEl, `Observing ${obs?.label ?? 'clone'} · O to exit`);
    } else {
      this.cloneObserveBannerEl.hidden = true;
    }

    if (this.cloneNetworkOpen) {
      this.renderCloneNetworkModal(snap);
    }
  }

  public updateClones(
    now: number,
    realDt: number,
    snap: CloneNetworkHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    const totalBodies = snap.clones.length + 1;
    const livingClones = snap.clones.filter((c) => c.status !== 'downed').length;
    const selected = snap.clones.find((c) => c.id === snap.selectedBodyId);

    this.updatePart2Instrument({
      phase: snap.observing ? 'Remote Observation' : `${snap.activeBodyLabel} · Active`,
      readoutVal: `${totalBodies}`,
      readoutUnit: totalBodies === 1 ? 'body' : 'bodies',
      gaugeFrac: livingClones / Math.max(1, this.settings.clones.maxClones),
      metaLeft: selected ? `Selected: ${selected.label} (${selected.status})` : 'No clone selected',
      metaRight: snap.previousBodyId !== null ? 'Z Return Prev · N Network' : 'Q Manifest · N Network',
      reticleLabel: snap.observing ? 'Observing' : selected ? selected.label : '',
      reticleTone: snap.observing ? 'ready' : '',
      reticleSub: selected ? 'H Inhabit · X Exchange · O Observe' : '',
    });
    this.showAbilityControls(snap.observing ? aimedHudControls.observe : undefined);
    this.updateAction(!snap.observing && snap.clones.length ? `${snap.activeBodyLabel} · Active` : '',
      selected ? selected.label : snap.clones.length ? 'N · Manage' : '');
    this.updateCloneRosterOverlay(snap, true);
    this.updateCarryHud(carry, false, '[ ]');
    const cloneFeedback = snap.feedback && !snap.feedback.startsWith('Succession') && !snap.feedback.endsWith(' defeated');
    if (snap.feedback && !cloneFeedback && now < snap.feedbackUntilMs) {
      this.notices.show(snap.feedback.replace('Succession →', 'Now inhabiting'), 'world', now);
    }
    this.updateFeedback(now, cloneFeedback ? { message: snap.feedback, untilMs: snap.feedbackUntilMs } : (feedback ?? null));
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `CLONES: ${snap.clones.length} | ACTIVE: ${snap.activeBodyLabel} (${snap.activeBodyHp}HP)`,
      `OBSERVING: ${snap.observing ? snap.observedBodyId : 'NO'} | RESERVE: ${snap.clones.find((c) => c.isReserve)?.label ?? 'NONE'}`,
    ]);
  }

  public updateTime(now: number, dt: number, time: TimeManipulation, carry: CarryHudSnapshot,
    physics: PhysicsRegistry, feedback?: CastingSystem['feedback']): void {
    const preview = time.rewinding;
    const cooldown = !time.stopped && time.cooldown > 0;
    this.updatePart2Instrument({
      phase: preview ? 'Rewind preview' : time.stopped ? 'Time stopped' : cooldown ? 'Stop cooldown' : 'Time manipulation',
      readoutVal: preview ? time.offset.toFixed(1) : cooldown ? Math.ceil(time.cooldown).toString() : time.available.toFixed(1),
      readoutUnit: preview ? 's ago' : cooldown ? 's' : 's recorded',
      gaugeFrac: preview ? time.offset / Math.max(0.1, time.available) :
        cooldown ? time.cooldown / Math.max(1, this.settings.time.cooldown) : time.available / this.settings.time.historySeconds,
      metaLeft: `${time.frozenCount}/${this.settings.time.freezeLimit} frozen`,
      metaRight: preview ? 'Release RMB to commit' : time.stopped ? 'Q Resume time' : 'Alt+X self · Shift+X object',
      reticleLabel: preview ? `${time.offset.toFixed(1)} s ago` : time.stopped ? 'World suspended' : '',
      reticleTone: preview || time.stopped ? 'ready' : '',
      reticleSub: carry.phase !== 'empty' && (preview || time.stopped) ? 'Put down the held object to rewind' : '',
    });
    this.showAbilityControls(preview ? aimedHudControls.rewind : time.stopped ? aimedHudControls.stopped : undefined);
    this.updateAction(preview ? 'Rewind' : time.stopped ? 'Time stopped' :
      time.frozenCount ? `${time.frozenCount} frozen` : '',
    preview ? `${time.offset.toFixed(1)} s ago` : time.stopped ? 'Q · Resume' : '',
    preview ? time.offset / Math.max(0.1, time.available) : undefined);
    if (time.message !== this.lastTimeMessage) {
      this.lastTimeMessage = time.message;
      if (time.message) this.notices.show(playerFeedback(time.message), 'warning', now);
    }
    this.updateCarryHud(carry, preview, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    if (this.debugVisible) this.updateDebug(dt, physics, undefined, undefined, carry, undefined, [
      `TIME: ${time.available.toFixed(1)} s HISTORY · ${time.frozenCount} FROZEN`,
      ...(time.restoreDiagnostic ? [`LAST RESTORE FAILURE: ${time.restoreDiagnostic}`] : []),
    ]);
  }

  public updateLimitless(now: number, dt: number, state: LimitlessController, carry: CarryHudSnapshot,
    physics: PhysicsRegistry, feedback?: CastingSystem['feedback']): void {
    const aiming = !!state.aiming;
    const charge = state.charge();
    const size = state.previewSize(state.technique, charge);
    const castingStatus = [
      state.blue ? 'Blue in flight' : state.field ? `Blue field · ${state.field.remaining.toFixed(1)} s` : '',
      state.red ? 'Red in flight' : '',
      state.purple ? 'Purple carving' : '',
    ].filter(Boolean).join(' · ');
    const hint = { blue: state.field || state.blue ? 'RMB end Blue' : `Orb range ${size.range.toFixed(0)} m`,
      red: state.red ? 'LMB airburst' : 'Alt+LMB radial',
      purple: `${this.settings.limitless.purpleMode} · ${size.range.toFixed(0)} m` }[state.technique];
    this.gameplayHudEl.dataset.spatial = state.technique;
    this.updatePart2Instrument({
      phase: state.infinity ? 'Infinity active' : 'Infinity off',
      readoutVal: SPATIAL_NAMES[state.technique],
      readoutUnit: `${state.outputPercent}% output`,
      gaugeFrac: charge,
      metaLeft: aiming ? `Charge ${Math.round(charge * 100)}% · ${size.radius.toFixed(1)} m` : castingStatus,
      metaRight: `Alt+wheel output · ${hint}`,
      reticleLabel: aiming && state.preview ? state.preview.valid ? state.preview.surface ? 'Surface aim' : 'Open aim' : 'Blocked' : '',
      reticleTone: aiming && state.preview ? state.preview.valid ? 'ready' : 'warn' : '',
      reticleSub: aiming ? state.preview?.stopLabel ?? '' : '',
    });
    this.showAbilityControls(aiming ? aimedHudControls.limitless : undefined);
    const selectedOutput = `${SPATIAL_NAMES[state.technique]} ${state.outputPercent}%`;
    if (selectedOutput !== this.lastOutput) {
      this.lastOutput = selectedOutput;
      this.outputUntil = now + 2200;
    }
    this.updateAction(aiming || now < this.outputUntil ? SPATIAL_NAMES[state.technique] :
      state.infinity ? 'Infinity' : '', aiming || now < this.outputUntil ? `${state.outputPercent}% output` : '',
    aiming ? charge : undefined);
    if (state.feedback !== this.lastLimitlessWarning) {
      this.lastLimitlessWarning = state.feedback ?? '';
      if (state.feedback) this.notices.show(playerFeedback(state.feedback), 'warning', now);
    }
    this.updateCarryHud(carry, aiming, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(dt, physics);
  }

  public updateMatter(now: number, dt: number, matter: MatterReconstruction, carry: CarryHudSnapshot,
    physics: PhysicsRegistry, feedback?: CastingSystem['feedback']): void {
    this.updatePart2Instrument({
      phase: matter.mode,
      readoutVal: matter.technique,
      readoutUnit: matter.count ? `${matter.eligible}/${matter.count} ready` : '',
      gaugeFrac: matter.count ? matter.eligible / matter.count : 0,
      metaLeft: `Radius ${this.settings.matter.radius} m`,
      metaRight: `Alt+wheel technique · ${matter.controlHint}`,
      reticleLabel: matter.label,
      reticleTone: matter.eligible ? 'ready' : matter.count ? 'warn' : '',
      reticleSub: matter.reason,
    });
    this.updateAction(matter.technique, matter.activeCast ? 'Casting' : '');
    if (matter.warning !== this.lastMatterWarning) {
      this.lastMatterWarning = matter.warning;
      if (matter.warning) this.notices.show(this.keys(playerFeedback(matter.warning)), 'warning', now);
    }
    this.updateCarryHud(carry, matter.activeCast, '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(dt, physics);
  }

  public updateSize(
    now: number,
    realDt: number,
    s: SizeHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback?: CastingSystem['feedback']
  ): void {
    const formatMass = (kg: number | null): string => {
      if (kg === null || !Number.isFinite(kg)) return '—';
      if (kg >= 1000) return `${(kg / 1000).toFixed(2)} t`;
      if (kg >= 100) return `${Math.round(kg)} kg`;
      return `${kg.toFixed(1)} kg`;
    };

    const modeBadge = s.targetMode === 'self' ? 'Self [Q]' : 'Object [Q]';
    const opBadge =
      s.activeOp === 'grow'
        ? 'Growing'
        : s.activeOp === 'shrink'
          ? 'Shrinking'
          : s.activeOp === 'blocked'
            ? 'Blocked'
            : 'Ready';

    const hasObjTarget = s.targetMode === 'object' && s.targetScale !== null;
    const activeScale = hasObjTarget ? s.targetScale! : s.playerScale;
    const unitText =
      s.targetMode === 'self'
        ? `~${(1.75 * s.playerScale).toFixed(1)}m tall`
        : hasObjTarget
          ? formatMass(s.targetMass)
          : 'self scale';

    const lawLabel = s.massPolicy === 'density' ? 'm ∝ s³' : 'Fixed m';
    const metaLeft =
      s.targetMode === 'self'
        ? `Stride ${Math.max(0.45, Math.min(2.5, Math.sqrt(s.playerScale))).toFixed(2)}× · ${s.scaleRangeLabel}`
        : hasObjTarget
          ? `${s.targetLabel} (1× ${formatMass(s.baseMass)})`
          : `Aim Object · ${s.scaleRangeLabel}`;
    const metaRight =
      s.targetMode === 'self'
        ? `Carry ${s.carryScalePolicy === 'scaled' ? 'Scaled' : 'Fixed'} · ${s.range.toFixed(0)}m`
        : `${lawLabel} · Self ${s.playerScale.toFixed(2)}×`;

    const toneState =
      s.activeOp !== 'idle'
        ? s.activeOp
        : activeScale > 1.01
          ? 'grow'
          : activeScale < 0.99
            ? 'shrink'
            : '';

    this.updatePart2Instrument({
      phase: `${modeBadge} · ${opBadge}`,
      readoutVal: `${activeScale.toFixed(2)}×`,
      readoutUnit: unitText,
      gaugeFrac: 0,
      metaLeft,
      metaRight,
      reticleLabel: s.reticleLabel,
      reticleTone: s.reticleTone,
      reticleSub: s.reticleSub,
    });

    // Apply centered bipolar logarithmic scale indicator around 1.00× baseline
    this.part2Panel.dataset.state = toneState;
    const minLog = Math.log(Math.max(0.05, Math.min(0.9, s.minScale)));
    const maxLog = Math.log(Math.max(1.1, s.maxScale));
    this.part2GaugeEl.style.transform = 'none';
    if (activeScale < 0.995) {
      const t = Math.min(1, Math.max(0, Math.log(Math.max(0.05, activeScale)) / minLog));
      const pct = t * 50;
      this.part2GaugeEl.style.left = `${(50 - pct).toFixed(2)}%`;
      this.part2GaugeEl.style.width = `${Math.max(1.5, pct).toFixed(2)}%`;
      this.part2GaugeEl.style.background =
        s.activeOp === 'blocked'
          ? '#ef7462'
          : 'linear-gradient(90deg, #49b8d8, #8ceaf8)';
      this.part2GaugeEl.style.boxShadow = '0 0 8px rgba(108, 216, 236, 0.55)';
    } else if (activeScale > 1.005) {
      const t = Math.min(1, Math.max(0, Math.log(activeScale) / maxLog));
      const pct = t * 50;
      this.part2GaugeEl.style.left = '50%';
      this.part2GaugeEl.style.width = `${Math.max(1.5, pct).toFixed(2)}%`;
      this.part2GaugeEl.style.background =
        s.activeOp === 'blocked'
          ? '#ef7462'
          : 'linear-gradient(90deg, #e5a356, #fae09b)';
      this.part2GaugeEl.style.boxShadow = '0 0 8px rgba(243, 193, 120, 0.55)';
    } else {
      this.part2GaugeEl.style.left = 'calc(50% - 3px)';
      this.part2GaugeEl.style.width = '6px';
      this.part2GaugeEl.style.background = '#f5ecd9';
      this.part2GaugeEl.style.boxShadow = '0 0 6px rgba(245, 236, 217, 0.6)';
    }

    this.updateAction(s.activeOp !== 'idle' || hasObjTarget || Math.abs(activeScale - 1) > .005 ?
      s.targetMode === 'self' ? 'Your size' : s.targetLabel : '', `${activeScale.toFixed(2)}×`);
    this.updateCarryHud(carry, s.activeOp === 'grow' || s.activeOp === 'shrink', '[ ]');
    this.updateFeedback(now, feedback ?? null);
    this.updateDebug(realDt, physics, undefined, undefined, carry, undefined, [
      `SIZE: ${s.targetMode.toUpperCase()} (${opBadge.toUpperCase()}) | SELF: ${s.playerScale.toFixed(2)}×`,
      `TARGET: ${s.targetLabel} | SCALE: ${(s.targetScale ?? 1).toFixed(2)}× | MASS: ${formatMass(s.targetMass)}`,
    ]);
  }

  private updatePart2Instrument(args: {
    phase: string;
    readoutVal: string;
    readoutUnit: string;
    gaugeFrac: number;
    metaLeft: string;
    metaRight: string;
    reticleLabel: string;
    reticleTone: string;
    reticleSub: string;
  }): void {
    if (this.detailedHud) {
      this.part2Panel.dataset.state = args.reticleTone;
      updateText(this.part2PhaseEl, playerFeedback(args.phase));
      updateText(this.part2ReadoutValEl, args.readoutVal);
      updateText(this.part2ReadoutUnitEl, args.readoutUnit);
      this.part2GaugeEl.style.transform = `scaleX(${Math.max(0, Math.min(1, args.gaugeFrac))})`;
      updateText(this.part2MetaLeftEl, this.keys(args.metaLeft));
      updateText(this.part2MetaRightEl, this.keys(args.metaRight));
    }
    const warning = ['warn', 'blocked', 'invalid'].includes(args.reticleTone);
    this.gameplayHudEl.dataset.targetWarning = String(warning);
    if (args.reticleLabel) {
      updateText(this.part2ReticlePillEl, this.keys(playerFeedback(args.reticleLabel)));
      this.part2ReticlePillEl.dataset.tone = args.reticleTone;
      this.part2ReticlePillEl.classList.remove('hidden');
    } else {
      this.part2ReticlePillEl.classList.add('hidden');
    }
    if (args.reticleSub && (this.detailedHud || warning)) {
      updateText(this.part2ReticleSubEl, this.keys(playerFeedback(args.reticleSub)));
      this.part2ReticleSubEl.classList.remove('hidden');
    } else {
      this.part2ReticleSubEl.classList.add('hidden');
    }
  }

  public updateSpectral(
    state: PhaseState, preference: 'selective' | 'full', depth: number, subterranean: boolean,
    heading: string, boundary: string, notice: string, ejecting: boolean,
    carry: CarryHudSnapshot, allowCarry: boolean, grounded: boolean, dt: number, physics: PhysicsRegistry
  ): void {
    this.spectralInstrument.dataset.state = state;
    this.showAbilityControls(state === 'full' ? aimedHudControls.phased : undefined);
    this.updateAction(state === 'full' ? 'Full Phase' : state === 'selective' ? 'Selective Phase' : '',
      depth > .08 ? `${depth.toFixed(1)} m below ground` : '');
    const label = { solid: 'Solid', selective: 'Selective', full: 'Full', embedded: 'Embedded' }[state];
    const title = ejecting ? 'Ejecting' : label;
    if (this.spectralState.textContent !== title) this.spectralState.textContent = title;
    const navigation = state === 'solid' ? `Next: ${preference === 'full' ? 'Full' : 'Selective'} · X to change`
      : subterranean || depth > 0.08 ? `${heading}  ·  ${depth.toFixed(1)} m below surface  ·  ↑ ${state === 'embedded' ? 'Q to phase out' : state === 'selective' ? 'X for Full Phase' : 'Space to ascend'}`
        : state === 'full' ? `${heading}  ·  Space rises  ·  Ctrl descends`
          : state === 'selective' ? (grounded ? 'Grounded' : 'Airborne') : '';
    const context = this.detailedHud ? navigation + (state !== 'solid' && carry.phase !== 'empty' ? '  ·  Held object phased' : '') : '';
    updateText(this.spectralNav, this.keys(context));
    const message = state === 'embedded' ? 'Trapped · Q to phase' : notice || boundary;
    this.spectralInstrument.dataset.warning = String(!!message);
    updateText(this.spectralNotice, this.keys(message));
    this.updateCarryHud(carry, state === 'embedded' || ejecting || (!allowCarry && carry.phase === 'empty'), '[ ]');
    this.updateDebug(dt, physics, undefined, undefined, carry);
  }

  public openPauseSettings(): void {
    this.openSettings('pause');
  }

  public updateCarryHud(carry: CarryHudSnapshot, suppressPrompt = false, rotateHint = 'Z/X'): void {
    if (this.menuScreen !== 'none' || suppressPrompt) {
      this.clearCarryUi();
      return;
    }
    const promptKey = carry.phase === 'empty' ? `${carry.hover.status}:${carry.hover.label}` :
      `${carry.phase}:${carry.blockedWarning}:${carry.canPlace}:${rotateHint}`;
    if (carry.phase === 'charging_throw') {
      this.carryChargeFillEl.style.transform = `scaleX(${carry.throwCharge})`;
    }
    if (promptKey === this.carryPromptKey) return;
    this.carryPromptKey = promptKey;
    if (carry.phase === 'empty') {
      this.carryChargeTrackEl.classList.add('hidden');
      const h = carry.hover;
      if (h.status === 'valid') {
        this.carryPromptEl.dataset.tone = 'ready';
        this.carryPromptEl.innerHTML = `<kbd>${this.keys('E')}</kbd> Pick up &middot; ${h.label}`;
        this.carryPromptEl.classList.remove('hidden');
      } else if (h.status === 'too_heavy' || h.status === 'too_large') {
        const reason = h.status === 'too_heavy' ? 'Too heavy' : 'Too large';
        this.carryPromptEl.dataset.tone = 'blocked';
        this.carryPromptEl.textContent = `${h.label} · ${reason}`;
        this.carryPromptEl.classList.remove('hidden');
      } else {
        this.carryPromptEl.classList.add('hidden');
        this.carryPromptEl.textContent = '';
      }
    } else {
      this.carryPromptEl.classList.remove('hidden');
      if (carry.blockedWarning) {
        this.carryPromptEl.dataset.tone = 'blocked';
        this.carryPromptEl.innerHTML = `Obstructed &middot; Back away, <kbd>${rotateHint}</kbd> Rotate or <kbd>RMB</kbd> Drop`;
      } else if (carry.phase === 'charging_throw') {
        this.carryPromptEl.dataset.tone = 'ready';
        this.carryPromptEl.textContent = `Charging throw · Release LMB`;
      } else {
        this.carryPromptEl.dataset.tone = carry.canPlace ? 'ready' : 'normal';
        const placePart = carry.canPlace ? `<kbd>${this.keys('E')}</kbd> Place &middot; ` : '';
        this.carryPromptEl.innerHTML = `${placePart}<kbd>LMB</kbd> Throw &middot; <kbd>RMB</kbd> Drop &middot; <kbd>${rotateHint}</kbd> Rotate`;
      }

      if (carry.phase === 'charging_throw') {
        this.carryChargeTrackEl.classList.remove('hidden');
        this.carryChargeFillEl.style.transform = `scaleX(${carry.throwCharge})`;
      } else {
        this.carryChargeTrackEl.classList.add('hidden');
      }
    }
  }

  public updateTeleport(
    now: number,
    realDt: number,
    tp: TeleportHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback: CastingSystem['feedback']
  ): void {
    const cdFrac =
      tp.onCooldown && tp.cooldownDurationSec > 0.001
        ? Math.max(0, Math.min(1, tp.cooldownRemainingSec / tp.cooldownDurationSec))
        : 0;
    const readyFrac = 1 - cdFrac;
    const circumference = 69.115;
    this.teleportReadinessArcEl.style.strokeDashoffset = `${(1 - readyFrac) * circumference}`;
    this.teleportReadinessEl.dataset.state = tp.onCooldown
      ? 'cooldown'
      : tp.mode === 'air'
        ? 'air'
        : 'ready';

    this.teleportPanel.dataset.mode = tp.mode;
    this.teleportPanel.dataset.cooldown = String(tp.onCooldown);
    this.teleportPhaseEl.textContent = tp.onCooldown
      ? `Recharging ${tp.cooldownRemainingSec.toFixed(1)}s`
      : tp.aiming
        ? tp.mode === 'air'
          ? 'Aiming · Air'
          : 'Aiming · Surface'
        : tp.mode === 'air'
          ? 'Ready · Air'
          : 'Ready';

    if (tp.resolution?.ok) {
      this.teleportDistEl.textContent = `${Math.round(tp.resolution.destination.distance)}`;
      this.teleportDistUnitEl.textContent = 'm target';
    } else {
      this.teleportDistEl.textContent = tp.mode === 'air' ? `${tp.airDistance}` : `${tp.maxRange}`;
      this.teleportDistUnitEl.textContent = tp.mode === 'air' ? 'm air' : 'm range';
    }
    this.teleportGaugeEl.style.transform = `scaleX(${readyFrac})`;
    this.teleportAirMetaEl.textContent = tp.airBlinkEnabled ? `Air ${tp.airDistance} m · Alt+wheel` : 'Air · Off';
    this.teleportMomMetaEl.textContent =
      tp.passengerLabel ? `Linked · ${tp.passengerLabel}` : tp.momentumMode === 'preserve' ? 'Momentum' : 'Stabilized';

    if (tp.aiming && tp.statusText) {
      this.teleportReticlePillEl.textContent = tp.statusText;
      const tone =
        tp.onCooldown || !tp.resolution?.ok
          ? 'invalid'
          : tp.resolution.destination.mode === 'air'
            ? 'air'
            : tp.resolution.destination.ledgeAssisted
              ? 'ledge'
              : 'surface';
      this.teleportReticlePillEl.dataset.tone = tone;
      this.teleportReticlePillEl.classList.remove('hidden');

      const airPart = tp.mode === 'air' ? `Alt+wheel · ${tp.airDistance} m · ` : tp.airBlinkEnabled ? 'Alt · Air · ' : '';
      updateText(this.teleportReticleSubEl,
        `${airPart}${tp.passengerLabel ? 'Shift+Y · Unlink passenger' : 'Y · Link passenger'}`);
      this.teleportReticleSubEl.classList.remove('hidden');
    } else if (!tp.aiming && tp.mode === 'air' && tp.airBlinkEnabled) {
      this.teleportReticlePillEl.textContent = `Air · ${tp.airDistance} m`;
      this.teleportReticlePillEl.dataset.tone = 'air';
      this.teleportReticlePillEl.classList.remove('hidden');
      this.teleportReticleSubEl.classList.add('hidden');
    } else {
      this.teleportReticlePillEl.classList.add('hidden');
      this.teleportReticleSubEl.classList.add('hidden');
    }


    this.showAbilityControls(tp.aiming ? aimedHudControls.blink : undefined);
    this.updateAction(tp.passengerLabel ? 'Passenger linked' : '', tp.passengerLabel);
    this.updateCarryHud(carry, tp.aiming);
    this.updateFeedback(now, feedback);
    this.updateDebug(realDt, physics, undefined, tp, carry);
  }

  public updateSwap(
    now: number,
    realDt: number,
    sw: SwapHudSnapshot,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback: CastingSystem['feedback']
  ): void {
    const cdFrac =
      sw.onCooldown && sw.cooldownDurationSec > 0.001
        ? Math.max(0, Math.min(1, sw.cooldownRemainingSec / sw.cooldownDurationSec))
        : 0;
    const readyFrac = 1 - cdFrac;
    const circumference = 69.115;
    this.swapReadinessArcEl.style.strokeDashoffset = `${(1 - readyFrac) * circumference}`;
    this.swapReadinessEl.dataset.state = sw.onCooldown
      ? 'cooldown'
      : sw.lockedA
        ? 'pair'
        : 'ready';

    this.swapPanel.dataset.pair = String(sw.lockedA !== null);
    this.swapPanel.dataset.cooldown = String(sw.onCooldown);
    this.swapPhaseEl.textContent = sw.onCooldown
      ? `Recovering ${sw.cooldownRemainingSec.toFixed(1)}s`
      : sw.lockedA
        ? 'A Locked · Select B'
        : sw.selfPrecisionAim
          ? 'Self Preview'
          : 'Ready';

    if (sw.resolution?.ok) {
      this.swapDistEl.textContent = `${Math.round(sw.resolution.plan.distanceFromPlayerB)}`;
      this.swapDistUnitEl.textContent = 'm target';
    } else if (sw.acquisition?.distance !== undefined) {
      this.swapDistEl.textContent = `${Math.round(sw.acquisition.distance)}`;
      this.swapDistUnitEl.textContent = 'm target';
    } else {
      this.swapDistEl.textContent = `${sw.maxRange}`;
      this.swapDistUnitEl.textContent = 'm range';
    }

    this.swapGaugeEl.style.transform = `scaleX(${readyFrac})`;
    this.swapMomMetaEl.textContent =
      sw.momentumMode === 'exchange'
        ? 'Exchange Vel.'
        : sw.momentumMode === 'stabilize'
          ? 'Stabilize'
          : 'Keep Own';
    this.swapAlignMetaEl.textContent = sw.slotAlignment === 'strict' ? 'Strict' : 'Support';

    if (sw.reticleLabel) {
      this.swapReticlePillEl.textContent = sw.reticleLabel;
      this.swapReticlePillEl.dataset.tone = sw.reticleTone;
      this.swapReticlePillEl.classList.remove('hidden');
    } else {
      this.swapReticlePillEl.classList.add('hidden');
    }

    if (sw.lockedA) {
      const a = sw.lockedA;
      const bName =
        sw.acquisition?.found && sw.acquisition.entity?.id !== a.ref.id
          ? sw.acquisition.label ?? 'Target B'
          : '—';
      let offDir = '';
      if (a.offscreen) {
        const deg = (a.offscreenAngleRad * 180) / Math.PI;
        const arrow =
          deg >= -22.5 && deg < 22.5
            ? '→'
            : deg >= 22.5 && deg < 67.5
              ? '↘'
              : deg >= 67.5 && deg < 112.5
                ? '↓'
                : deg >= 112.5 && deg < 157.5
                  ? '↙'
                  : deg <= -22.5 && deg > -67.5
                    ? '↗'
                    : deg <= -67.5 && deg > -112.5
                      ? '↑'
                      : deg <= -112.5 && deg > -157.5
                        ? '↖'
                        : '←';
        offDir = ` ${arrow}`;
      }
      const stateStr =
        a.outOfRangeSinceMs !== null
          ? ' · Out of range'
          : a.obstructed
            ? ' · Obstructed'
            : ` · ${Math.round(a.distance)}m${offDir}`;
      this.swapPairPillEl.textContent = `A: ${a.label}${stateStr}  |  B: ${bName}`;
      this.swapPairPillEl.dataset.state =
        a.outOfRangeSinceMs !== null ? 'out_of_range' : a.obstructed ? 'obstructed' : 'valid';
      this.swapPairPillEl.classList.remove('hidden');
    } else if (this.detailedHud && sw.hasRepeatPair && sw.repeatPairLabel) {
      this.swapPairPillEl.textContent = `Z · ${sw.repeatPairLabel}`;
      this.swapPairPillEl.dataset.state = 'valid';
      this.swapPairPillEl.classList.remove('hidden');
    } else {
      this.swapPairPillEl.classList.add('hidden');
    }

    if (sw.reticleSub && (sw.selfPrecisionAim || this.detailedHud)) {
      updateText(this.swapReticleSubEl, this.keys(sw.reticleSub));
      this.swapReticleSubEl.classList.remove('hidden');
    } else {
      this.swapReticleSubEl.classList.add('hidden');
    }


    this.showAbilityControls(sw.lockedA ? aimedHudControls.pair : undefined);
    this.updateAction(sw.lockedA ? 'Select a second target' : '', sw.lockedA?.label);
    this.updateCarryHud(carry, sw.selfPrecisionAim, 'Alt+Mouse / [ ]');
    this.updateFeedback(now, feedback);
    this.updateDebug(realDt, physics, undefined, undefined, carry, sw);
  }

  public updateSpeed(
    now: number,
    realDt: number,
    ss: SuperSpeedMotion,
    carry: CarryHudSnapshot,
    physics: PhysicsRegistry,
    feedback: CastingSystem['feedback'],
    worldDtLast: number
  ): void {
    const stateLabel =
      ss.supportMode === 'wallRun'
        ? (ss.wallMode === 'vertical' ? 'Wall Climb' : 'Wall Run')
        : ss.supportMode === 'waterRun'
          ? 'Water Run'
          : ss.supportMode === 'airborne'
            ? 'Airborne'
            : ss.intent === 'brake' && ss.horizSpeed > 3
              ? 'Braking'
              : ss.intent === 'sprint' && ss.horizSpeed > 6
                ? 'Sprinting'
                : ss.horizSpeed > 0.6
                  ? 'Walking'
                  : 'Grounded';

    this.speedPhaseEl.textContent = stateLabel;
    this.speedValueEl.textContent = ss.horizSpeed.toFixed(0);
    const gaugeCap = Math.max(1, ss.getDisplaySpeedCap());
    this.speedGaugeEl.style.transform = `scaleX(${Math.min(1, ss.horizSpeed / gaugeCap)})`;

    const pct = Math.round(ss.perception.scale * 100);
    const active = ss.perception.isActiveOrEntering() || ss.perception.scale < 0.98;
    this.speedPanel.dataset.perception = active ? 'active' : 'off';
    const ending = ss.perception.phase === 'exiting';
    this.showAbilityControls(active ? aimedHudControls.perception : undefined);
    this.updateAction(active ? ending ? 'Resuming time' : 'Accelerated Perception' : '',
      ss.perception.durationLimitSec > 0 && active ? `${ss.perception.remainingSec.toFixed(1)} s` : '');
    this.speedPerceptionEl.textContent = ending ? `RESUMING · ${pct}% WORLD` : active ?
      `ACCELERATED PERCEPTION · ${pct}% WORLD` : 'WORLD · 100%';
    this.speedTimerEl.textContent =
      ss.perception.isActiveOrEntering() && ss.perception.durationLimitSec > 0
        ? `${ss.perception.remainingSec.toFixed(1)}s`
        : '';


    this.updateCarryHud(carry);

    this.updateFeedback(now, feedback);
    this.updateDebug(realDt, physics, {
      desiredSpeed: ss.desiredSpeed,
      actualSpeed: ss.horizSpeed,
      supportMode: stateLabel,
      worldDt: worldDtLast,
      sweepCount: ss.lastSweepCount,
      impactOutcome: ss.lastImpactLabel,
      carryText: carry.phase === 'empty' ? 'None' : `${carry.heldLabel} (${carry.heldMass.toFixed(1)})`,
    });
  }

  public updateFlight(now: number, dt: number, flight: FlightMotion, physics: PhysicsRegistry, feedback: CastingSystem['feedback']): void {
    this.flightPanel.dataset.phase = flight.phase;
    this.showAbilityControls(flight.active ? aimedHudControls.flight : undefined);
    this.updateAction(flight.atBoundary ? 'Turn back' :
      flight.phase === 'boost' ? 'Boost' : flight.phase === 'brake' ? 'Air brake' : '');
    this.flightPhase.textContent = flight.phase;
    this.flightSpeed.textContent = flight.speed.toFixed(0);
    this.flightAltitude.textContent = flight.altitude.toFixed(0);
    this.flightBoundary.hidden = !flight.atBoundary;
    this.flightGauge.style.transform = `scaleX(${Math.min(1, flight.speed / CONFIG.flight.boostSpeed)})`;
    this.updateFeedback(now, feedback);
    this.updateDebug(dt, physics);
  }

  public setMode(mode: 'start' | 'playing' | 'paused', front: FrontScreen = 'title'): void {
    this.showMenu(mode === 'start' ? front : mode === 'paused' ? 'pause' : 'none');
  }

  public setViewModeDisplay(mode: ViewMode): void {
    this.viewPillEl.textContent = this.keys(mode === 'third' ? 'Third person · V' : 'First person · V');
  }

  public setLocation(name: string): void {
    const now = performance.now();
    if (name !== this.locationCandidate) {
      this.locationCandidate = name;
      this.locationCandidateSince = now;
    } else if (this.locationText.textContent !== name && now - this.locationCandidateSince > 400) {
      this.locationText.textContent = name;
      this.locationTimer = now + 2350;
    }
    this.locationText.classList.toggle('shown', now < this.locationTimer);
  }

  public setCameraDistanceDisplay(dist: number): void {
    this.settings.cameraDistance = dist;
  }

  public setMuteDisplay(muted: boolean): void {
    this.settings.muted = muted;
    this.muteBadgeEl.textContent = muted ? 'MUTED (M)' : 'AUDIO ON';
    this.muteBadgeEl.classList.toggle('muted', muted);
    const muteBox = this.root.querySelector<HTMLInputElement>('#set-mute');
    if (muteBox) muteBox.checked = muted;
  }

  public setRenderStats(calls: number, triangles: number): void {
    this.renderCalls = calls;
    this.renderTriangles = triangles;
  }

  public toggleDebug(): boolean {
    this.debugShortcut = !this.debugShortcut;
    this.debugVisible = this.debugShortcut || this.settings.hudMode === 'developer';
    this.debugEl.style.display = this.debugVisible ? 'block' : 'none';
    return this.debugVisible;
  }

  public update(
    now: number,
    realDt: number,
    casting: CastingSystem,
    physics: PhysicsRegistry
  ): void {
    const inFocus = casting.state === 'FOCUS';
    const activeForm = inFocus ? 'Dismantle · Focus' : `Dismantle · ${casting.slashForm}`;
    updateText(this.techniqueName, activeForm);
    const slashOutput = casting.slashForm === 'Omnidirectional Slash'
      ? `${casting.slashForm} ${casting.omniSlashCount}` : casting.slashForm;
    if (slashOutput !== this.lastOutput) {
      const previousForm = this.lastOutput;
      this.lastOutput = slashOutput;
      this.outputUntil = previousForm ? now + 2200 : 0;
    }
    this.showAbilityControls(inFocus ? aimedHudControls.focus : undefined);
    this.updateAction(!inFocus && now < this.outputUntil ? casting.slashForm : '',
      casting.slashForm === 'Omnidirectional Slash' ? `${casting.omniSlashCount} cuts` : '');
    this.canvasEl.classList.toggle('in-focus', inFocus);
    this.focusVignetteEl.classList.toggle('active', inFocus);
    this.focusOverlayEl.classList.toggle('active', inFocus);
    this.focusOverlayEl.setAttribute('aria-hidden', String(!inFocus));
    this.crosshairEl.classList.toggle('dimmed', inFocus);

    const energyPct = Math.max(0, Math.min(100, casting.energy));
    this.energyFillEl.closest('.energy-wrap')?.classList.toggle('hidden', casting.authorize !== undefined);
    this.energyFillEl.style.width = `${energyPct}%`;
    this.energyNumEl.textContent = `${Math.floor(energyPct)} / ${CONFIG.casting.energy.max}`;

    const cdRem = casting.getCooldownRemainingMs(now);
    const onCooldown = cdRem > 0 && casting.cooldownDurationMs > 0;
    this.abilityBadgeEl.classList.toggle('cooldown', onCooldown);
    if (onCooldown) {
      const ratio = Math.min(1, cdRem / casting.cooldownDurationMs);
      this.cooldownSweepEl.style.transform = `scaleY(${ratio})`;
      this.cooldownTextEl.textContent = `${(cdRem / 1000).toFixed(1)}s`;
    } else {
      this.cooldownSweepEl.style.transform = 'scaleY(0)';
      this.cooldownTextEl.textContent = '';
    }

    this.updateFeedback(now, casting.feedback);

    if (inFocus) {
      const remMs = casting.getFocusRemainingMs(now);
      const frac = Math.max(0, Math.min(1, remMs / CONFIG.casting.focusMaxMs));
      this.focusProgress.style.transform = `scaleX(${frac})`;
      this.focusTimerText.textContent = `${(remMs / 1000).toFixed(1)} s`;

      const maxAllowed = casting.getMaxAffordableStrokes();
      this.focusCountText.textContent = `${casting.strokes.length} / ${maxAllowed} cuts`;
      this.focusCostText.textContent = `${casting.getQueuedEnergyCost()} energy`;
      Array.from(this.focusSlots.children).forEach((slot, index) => {
        slot.classList.toggle('is-queued', index < casting.strokes.length);
        slot.classList.toggle('is-unavailable', index >= maxAllowed);
      });
      this.focusIntent.textContent = casting.drag.active
        ? (!casting.drag.valid ? 'Draw a longer stroke'
          : casting.focusPreview === 'intersect' ? 'Cut crosses a surface'
          : casting.focusPreview === 'partial' ? 'Extend across the target'
          : casting.focusPreview === 'clear' ? 'Clear air' : 'Tracing cut')
        : (casting.strokes.length >= maxAllowed ? 'Queue ready to release' : 'Draw across a target');

      this.renderFocusSvg(casting);
    }

    this.updateDebug(realDt, physics);
  }

  private updateFeedback(now: number, feedback: CastingSystem['feedback']): void {
    if (!feedback || now >= feedback.untilMs) return;
    // Snapshots may extend an unchanged failure on every frame while a key is held.
    const sameEvent = this.latestFeedback === feedback.message && this.latestFeedbackUntil + 32 >= now;
    this.latestFeedback = feedback.message;
    this.latestFeedbackUntil = feedback.untilMs;
    if (!sameEvent) this.notices.show(this.keys(playerFeedback(feedback.message)), 'warning', now);
  }

  private showAbilityGuidance(ability: ActiveAbility): void {
    const notice = this.techniqueName.closest('.top-left-bar')!;
    const row = ABILITY_META[ability]?.controls[0];
    const firstUse = this.settings.hints && this.settings.hudMode !== 'hidden' &&
      !this.seenHints.has(ability) && !!row;
    this.switchHint.hidden = !firstUse;
    if (firstUse) this.switchHint.innerHTML = `${renderKeycaps(row.keys.map((key) => this.keys(key)))} <span>${this.keys(row.action)}</span>`;
    notice.classList.add('recent-equip');
    window.clearTimeout(this.guidanceTimer);
    this.guidanceTimer = window.setTimeout(() => {
      notice.classList.remove('recent-equip');
      this.switchHint.hidden = true;
      if (!firstUse) return;
      this.seenHints.add(ability);
      try { window.localStorage.setItem('field-zero-seen-hints', [...this.seenHints].join(',')); }
      catch { /* preferences can be unavailable */ }
    }, firstUse ? 6200 : 2100);
  }

  public advanceControlsGuide(action: 'move' | 'cast' | 'wheel'): void {
    const step = ['move', 'cast', 'wheel'].indexOf(action) + 1;
    if (this.tutorialStep !== step) return;
    this.tutorialStep = step < 3 ? step + 1 : 0;
    this.syncTutorial();
    if (step === 3) {
      const replay = this.toolRoot.querySelector('#btn-tutorial');
      if (replay) updateText(replay as HTMLElement, 'Replay the controls guide');
      try { window.localStorage.setItem('field-zero-controls-guide', 'complete'); }
      catch { /* preferences can be unavailable */ }
    }
  }

  private syncTutorial(): void {
    const lessons = [
      ['WASD', 'Move around'],
      [this.keys('Q'), 'Try your equipped ability'],
      ['Tab', 'Open the ability wheel'],
    ];
    const lesson = lessons[this.tutorialStep - 1];
    this.tutorialPrompt.hidden = !lesson;
    this.toolRoot.querySelector<HTMLElement>('#btn-tutorial-stop')!.hidden = !lesson;
    if (lesson) this.tutorialPrompt.innerHTML = `${renderKeycaps([lesson[0]])} <span>${lesson[1]}</span>`;
  }

  private updateAction(label: string, value = '', fraction?: number): void {
    this.actionHud.hidden = !label;
    if (!label) return;
    updateText(this.actionLabel, label);
    updateText(this.actionValue, this.keys(value));
    this.actionTrack.hidden = fraction === undefined;
    if (fraction !== undefined) {
      this.actionFill.style.transform = `scaleX(${Math.max(0, Math.min(1, fraction))})`;
    }
  }

  private showAbilityControls(context?: HudControlContext): void {
    if (this.displayedControlAbility === this.activeHudAbility && this.displayedControlContext === context) return;
    this.displayedControlAbility = this.activeHudAbility;
    this.displayedControlContext = context;
    this.drawAbilityControls();
  }

  private drawAbilityControls(): void {
    if (!this.displayedControlAbility) return;
    const context = this.displayedControlContext;
    const controls = resolveAbilityHudControls(this.displayedControlAbility, context);
    this.abilityControlsEl.innerHTML = controls.map(([key, action]) =>
      `<span class="ability-control">${renderKeycaps([this.keys(key)])} <span>${action}</span></span>`
    ).join('');
  }

  private showChangedSelection(selection: string, now: number): boolean {
    if (this.lastOutput !== selection) {
      this.outputUntil = this.lastOutput ? now + 2100 : 0;
      this.lastOutput = selection;
    }
    return now < this.outputUntil;
  }

  private updateDebug(
    realDt: number,
    physics: PhysicsRegistry,
    speedDebug?: {
      desiredSpeed: number;
      actualSpeed: number;
      supportMode: string;
      worldDt: number;
      sweepCount: number;
      impactOutcome: string;
      carryText: string;
    },
    teleportDebug?: TeleportHudSnapshot,
    teleportCarry?: CarryHudSnapshot,
    swapDebug?: SwapHudSnapshot,
    part2Lines?: string[]
  ): void {
    if (this.debugVisible) {
      const instFps = realDt > 0 ? 1 / realDt : 60;
      this.smoothedFps = this.smoothedFps * 0.9 + instFps * 0.1;
      const now = performance.now();
      if (now < this.nextDebugUpdate) return;
      this.nextDebugUpdate = now + 180;
      const totalBodies = physics.getTotalBodyCount();
      const dynBodies = physics.getDynamicBodyCount();
      const activeFrags = physics.getActiveFragmentCount();
      const lines = [
        `FRAME: ${(1000 / Math.max(1, this.smoothedFps)).toFixed(1)} ms · ${this.smoothedFps.toFixed(0)} FPS`,
        `RENDER: ${this.renderCalls} DRAWS · ${this.renderTriangles.toLocaleString()} TRIANGLES`,
        `SLICEABLES: ${totalBodies} (${dynBodies} DYN, ${activeFrags} FRAGS)`,
        `TIMESCALE: ${(physics.getTimeScale() * 100).toFixed(1)}%`,
      ];
      if (this.latestFeedback) lines.push(`LAST FEEDBACK: ${this.latestFeedback}`);
      if (this.debugCollider) lines.push(`AIM: ${this.debugCollider}`);
      if (speedDebug) {
        lines.push(
          `SPEED: ${speedDebug.actualSpeed.toFixed(1)} / ${speedDebug.desiredSpeed.toFixed(1)} m/s`,
          `STATE: ${speedDebug.supportMode} (worldDt=${(speedDebug.worldDt * 1000).toFixed(2)}ms)`,
          `SWEEPS: ${speedDebug.sweepCount} | IMPACT: ${speedDebug.impactOutcome}`,
          `CARRY: ${speedDebug.carryText}`
        );
      } else if (teleportDebug) {
        const res = teleportDebug.resolution;
        const targetInfo = res?.ok
          ? `${res.destination.distance.toFixed(1)}m (${res.destination.surfaceLabel})`
          : (res?.label ?? 'None');
        const carryStr = teleportCarry && teleportCarry.phase !== 'empty'
          ? `${teleportCarry.heldLabel} (${teleportCarry.heldMass.toFixed(1)})`
          : 'None';
        const pf = teleportDebug.playerFeet;
        lines.push(
          `POS: ${pf.x.toFixed(1)}, ${pf.y.toFixed(1)}, ${pf.z.toFixed(1)}`,
          `TELEPORT: ${teleportDebug.mode.toUpperCase()} | CD: ${teleportDebug.cooldownRemainingSec.toFixed(2)}s`,
          `TARGET: ${targetInfo}`,
          `AIR DIST: ${teleportDebug.airDistance}m | MOM: ${teleportDebug.momentumMode}`,
          `CARRY: ${carryStr}`
        );
      } else if (swapDebug) {
        const res = swapDebug.resolution;
        const targetStr = res?.ok
          ? `${res.plan.moveA.label} (${res.plan.moveA.destSlot.kind}) ⇄ ${res.plan.moveB.label} (${res.plan.moveB.destSlot.kind})`
          : (res?.label ?? swapDebug.acquisition?.reasonLabel ?? 'None');
        const lockStr = swapDebug.lockedA ? `${swapDebug.lockedA.label} (#${swapDebug.lockedA.ref.id})` : 'None';
        const carryStr = teleportCarry && teleportCarry.phase !== 'empty'
          ? `${teleportCarry.heldLabel} (${teleportCarry.heldMass.toFixed(1)})`
          : 'None';
        lines.push(
          `SWAP: ${swapDebug.momentumMode.toUpperCase()} | ALIGN: ${swapDebug.slotAlignment.toUpperCase()} | CD: ${swapDebug.cooldownRemainingSec.toFixed(2)}s`,
          `LOCK A: ${lockStr}`,
          `PLAN: ${targetStr}`,
          `CARRY: ${carryStr}`
        );
      } else if (part2Lines && part2Lines.length > 0) {
        lines.push(...part2Lines);
      } else {
        lines.push(
          `SLICES: ${physics.totalSlicesCount}`,
          `LAST CAST FRAGS: ${physics.lastCastFragments}`,
          `GEO EXEC: ${physics.lastGeometryExecMs.toFixed(2)} ms`
        );
      }
      updateText(this.debugEl, lines.join('\n'));
    }
  }

  private renderFocusSvg(casting: CastingSystem): void {
    const { viewportW: w, viewportH: h, cursorX: cx, cursorY: cy, drag } = casting;
    const toX = (x: number) => (x * 0.5 + 0.5) * w;
    const toY = (y: number) => (0.5 - y * 0.5) * h;
    const queued = casting.strokes.map((stroke, index) => {
      const ax = toX(stroke.axNdc);
      const ay = toY(stroke.ayNdc);
      const bx = toX(stroke.bxNdc);
      const by = toY(stroke.byNdc);
      const length = Math.max(1, Math.hypot(bx - ax, by - ay));
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      const tx = -(by - ay) * 2.7 / length;
      const ty = (bx - ax) * 2.7 / length;
      return `<g class="focus-blade">
        <path class="focus-blade-shadow" d="M${ax} ${ay}L${bx} ${by}"/>
        <path class="focus-blade-edge" d="M${ax} ${ay}Q${mx + tx} ${my + ty} ${bx} ${by}Q${mx - tx} ${my - ty} ${ax} ${ay}Z"/>
        <circle cx="${ax}" cy="${ay}" r="2.6"/><circle cx="${bx}" cy="${by}" r="2.6"/>
        <text x="${bx + 7}" y="${by - 7}">${index + 1}</text>
      </g>`;
    }).join('');
    const hint = casting.focusPreview ?? 'clear';
    const gesture = drag.active
      ? `<g class="focus-drag" data-target="${hint}">
        ${drag.valid ? `<path class="focus-extension" d="M${drag.effAx} ${drag.effAy}L${drag.effBx} ${drag.effBy}"/>` : ''}
        <path class="${drag.valid ? 'focus-raw' : 'focus-raw invalid'}" d="M${drag.startX} ${drag.startY}L${cx} ${cy}"/>
      </g>` : '';
    const cursor = `<g class="focus-cursor" transform="translate(${cx} ${cy})">
      <path d="M-12 0H-6M6 0h6M0 -12v6M0 6v6"/><circle cx="0" cy="0" r="2.5"/>
    </g>`;
    const drawing = queued + gesture + cursor;
    const viewBox = `0 0 ${w} ${h}`;
    if (this.focusSvg.getAttribute('viewBox') !== viewBox) this.focusSvg.setAttribute('viewBox', viewBox);
    if (drawing !== this.focusDrawing) {
      this.focusDrawing = drawing;
      this.focusSvg.innerHTML = drawing;
    }
  }

}

export function showFatalError(root: HTMLElement, title: string, detail: string, cause?: unknown): void {
  if (cause) console.error("FIELD ZERO startup failed", cause);
  root.innerHTML = `
    <div class="modal-overlay">
      <div class="modal-card compact" role="alert">
        <h2 class="modal-title small"></h2>
        <p class="error-detail"></p>
        <button type="button" class="primary-btn">Reload game</button>
      </div>
    </div>
  `;
  root.querySelector('h2')!.textContent = title;
  root.querySelector('p')!.textContent = detail;
  root.querySelector('button')!.addEventListener('click', () => location.reload());
}
