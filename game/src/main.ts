import { logicalKey } from './controlBindings';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Arena } from './arena';
import { ActorRegistry, type ActorKey } from './actorInteractions';
import { executeTechnique, Factions, normalizeStats, PlayerSession, TECHNIQUES } from './combatRules';
import type { Technique } from './combatRules';
import { FoundationUi } from './foundationUi';
import { ScenarioDirector } from './scenarios';
import { AirBendingController } from './airBending';
import { AirEffects } from './airEffects';
import { loadAllGameAssets } from './assetLoader';
import { AudioEngine } from './audio';
import { CastingSystem } from './casting';
import { EarthBendingController } from './earthBending';
import { EarthEffects } from './earthEffects';
import {
  ActiveAbility,
  CONFIG,
  loadUserSettings,
  saveUserSettings,
  UserSettings,
} from './config';
import { EffectsManager } from './effects';
import { FireBendingController, FireGrid } from './fireBending';
import { FireEffects } from './fireEffects';
import { FlightEffects } from './flightEffects';
import { FrontScreen, HudManager, showFatalError } from './hud';
import { ImpactCue } from './impact';
import { createValleyEnvironmentMap, initPbrMaterialLibrary } from './materials';
import { MaterialStateRegistry } from './materialState';
import { PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import { CharacterStage, frameValleyMenu, valleyLocation } from './presentation';
import { SpectralEffects } from './spectralEffects';
import { SpectralPhase } from './spectralPhase';
import { SuperSpeedEffects } from './superSpeedEffects';
import { SwapController } from './swap';
import { SwapEffects } from './swapEffects';
import { TelekinesisController } from './telekinesis';
import { TelekinesisEffects } from './telekinesisEffects';
import { TeleportController } from './teleport';
import { TeleportEffects } from './teleportEffects';
import { WaterBendingController } from './waterBending';
import { WaterEffects } from './waterEffects';
import { WaterFlowSystem } from './waterFlow';
import { PortalsController } from './portals';
import { PortalEffects } from './portalEffects';
import { SizeController } from './sizeManipulation';
import { SizeEffects } from './sizeEffects';
import { LightningController } from './lightning';
import { LightningEffects } from './lightningEffects';
import { TimeManipulation } from './timeManipulation';
import { MatterReconstruction } from './matterReconstruction';
import { ExplosionController } from './explosion';
import { ExplosionEffects } from './explosionEffects';
import { LimitlessController } from './limitless';
import { LimitlessEffects } from './limitlessEffects';
import { NpcSystem } from './npcSystem';
import { ConsciousnessNetwork, type TransferResult } from './shadowClones';
import { ShadowCloneEffects } from './shadowCloneEffects';
import './style.css';
import './presentation.css';
import './worldPresentation.css';
import './fieldZero.css';
import './playPresentation.css';
import { getTerrainHeight } from './terrain';
import { ObjectPlacement, ValleySetup } from './worldObjects';
import { WORLD_BOUNDS } from './worldLayout';

async function bootstrap(): Promise<void> {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;

  const testCanvas = document.createElement('canvas');
  const gl2 = testCanvas.getContext('webgl2');
  if (!gl2) {
    showFatalError(
      appRoot,
      'Graphics unavailable',
      'Open FIELD ZERO in a desktop browser with WebGL 2 enabled.'
    );
    return;
  }

  let settings = loadUserSettings();
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motionIsReduced = () => settings.reducedMotion || settings.reducedEffects || prefersReducedMotion.matches;
  const bootMessage = appRoot.querySelector('#boot-message');

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.info.autoReset = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  appRoot.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(CONFIG.palette.fog);
  scene.fog = new THREE.Fog(CONFIG.palette.fog, 115, 450);
  scene.environment = createValleyEnvironmentMap(renderer);
  scene.environmentIntensity = 0.68;

  const camera = new THREE.PerspectiveCamera(
    settings.fov,
    window.innerWidth / window.innerHeight,
    0.08,
    920
  );

  const physics = new PhysicsRegistry(scene);
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  let assets;
  try {
    const [, loadedAssets] = await Promise.all([
      physics.init(),
      loadAllGameAssets(maxAniso),
      initPbrMaterialLibrary(maxAniso),
    ]);
    assets = loadedAssets;
  } catch (err) {
    showFatalError(
      appRoot,
      'FIELD ZERO could not start',
      'The world could not load. Reload the game to try again.',
      err
    );
    return;
  }

  if (bootMessage) bootMessage.textContent = 'Preparing the world…';
  const arena = new Arena(scene, physics, assets, settings.world);
  arena.buildStaticEnvironment(settings.quality);
  arena.applyQuality(settings.quality,settings.environmentGraphics);
  arena.spawnProps();
  const placement = new ObjectPlacement(scene, physics, assets);

  if (assets.characters.adventurer.model === assets.characters.mage.model) {
    settings = { ...settings, character: 'mage' };
  }
  const player = new PlayerController(camera, physics, scene, assets.characters[settings.character]);
  player.init();
  player.setViewMode(settings.preferredView);
  player.setOrbitDistance(settings.cameraDistance);
  player.sensitivity = settings.sensitivity;
  player.cameraMotion = motionIsReduced() ? 0 : settings.cameraMotion;
  player.setOverviewMode(true);

  const audio = new AudioEngine();
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted);
  audio.setAmbienceVolume(settings.ambience);
  audio.setEffectsVolume(settings.effectsVolume);

  const effects = new EffectsManager(scene, renderer, camera, assets.particles.smoke, assets.particles.slash);
  effects.cameraMotion = player.cameraMotion;
  effects.bloomIntensity = settings.bloomIntensity;
  const characterStage = new CharacterStage(scene.environment);
  characterStage.show(settings.character, assets.characters[settings.character]);
  effects.setCharacter(settings.character);
  let flightEffects: FlightEffects | undefined;
  let speedEffects: SuperSpeedEffects | undefined;
  let teleportEffects: TeleportEffects | undefined;
  let swapEffects: SwapEffects | undefined;
  let tkEffects: TelekinesisEffects | undefined;
  let fireEffects: FireEffects | undefined;
  let airEffects: AirEffects | undefined;
  let earthEffects: EarthEffects | undefined;
  const materialState = new MaterialStateRegistry(physics);
  const fireGrid = new FireGrid();
  const physicalCarry = new PhysicalCarrySystem(physics, scene);
  const phase = new SpectralPhase(physics, player, physicalCarry);
  const spectralEffects = new SpectralEffects(scene, physics, effects.viewmodelScene, arena.getSkyDome());
  effects.baseFov = settings.fov;
  effects.reducedEffects = settings.reducedEffects;
  effects.applyQuality(settings.quality, settings.renderScale);
  effects.onResize(window.innerWidth, window.innerHeight);

  const casting = new CastingSystem(camera, physics, player, effects, audio);
  casting.setViewport(window.innerWidth, window.innerHeight);
  const teleport = new TeleportController(
    camera,
    physics,
    player,
    physicalCarry,
    effects,
    audio,
    () => teleportEffects ??= new TeleportEffects(scene,assets.characters[settings.character])
  );
  teleport.configure(settings.reducedFlashes ? { ...settings.teleport, reducedFlashes: true } : settings.teleport);
  const swap = new SwapController(
    camera,
    physics,
    player,
    physicalCarry,
    teleport.relocation,
    effects,
    audio,
    () => swapEffects ??= new SwapEffects(scene,assets.characters[settings.character])
  );
  swap.configure(settings.reducedFlashes ? { ...settings.swap, reducedFlashes: true } : settings.swap);
  const telekinesis = new TelekinesisController(
    camera,
    physics,
    player,
    effects,
    audio,
    () => (tkEffects ??= new TelekinesisEffects(scene, assets.particles.smoke))
  );
  telekinesis.configure(settings.telekinesis);
  const fire = new FireBendingController(
    physics,
    player,
    materialState,
    fireGrid,
    effects,
    audio,
    () => (fireEffects ??= new FireEffects(scene, assets.particles.smoke))
  );
  fire.configure(settings.fire);
  const air = new AirBendingController(
    physics,
    player,
    effects,
    audio,
    () => (airEffects ??= new AirEffects(scene, assets.particles.smoke))
  );
  air.configure(settings.air);
  const earth = new EarthBendingController(
    physics,
    arena,
    player,
    effects,
    audio,
    () => (earthEffects ??= new EarthEffects(scene, assets.particles.smoke))
  );
  earth.configure(settings.earth);
  const waterFlow = new WaterFlowSystem(scene, physics, () => arena.getTerrainEditRevision());
  waterFlow.configure(settings.water.localFlowEnabled, settings.quality, settings.water.effectIntensity);
  const waterEffects = new WaterEffects(scene);
  const water = new WaterBendingController(
    physics,
    player,
    audio,
    waterEffects,
    waterFlow,
    fireGrid,
    materialState,
    settings.water,
    (pos, strength) => arena.splash(pos, strength)
  );
  water.configure(settings.water);
  water.setActive(settings.ability === 'water');
  const portalEffects = new PortalEffects(scene, assets.characters[settings.character]);
  const portals = new PortalsController(
    camera,
    physics,
    player,
    physicalCarry,
    audio,
    portalEffects,
    settings.portals,
    () => arena.getTerrainEditRevision()
  );
  portals.setActive(settings.ability === 'portals');
  physics.setPortalStepHooks(
    (dt) => {
      if (activeAbility !== 'intangibility' && (activeAbility === 'portals' || portals.hasOpenPortals())) {
        portals.stepBeforePhysics(dt);
      }
    },
    (dt) => {
      if (activeAbility !== 'intangibility' && (activeAbility === 'portals' || portals.hasOpenPortals())) {
        portals.stepAfterPhysics(dt);
      }
    }
  );
  const sizeEffects = new SizeEffects(scene);
  const size = new SizeController(
    camera,
    physics,
    player,
    physicalCarry,
    sizeEffects,
    audio,
    settings.size
  );
  size.setActive(settings.ability === 'size');
  let lightningEffects: LightningEffects | undefined;
  const lightning = new LightningController(
    camera,
    physics,
    player,
    materialState,
    waterFlow,
    effects,
    audio,
    () => (lightningEffects ??= new LightningEffects(scene, assets.particles.smoke)),
    () => arena.environment.wetness
  );
  lightning.configure(settings.lightning, settings.reducedFlashes || settings.reducedEffects);
  lightning.setActive(settings.ability === 'lightning');
  let explosionEffects: ExplosionEffects | undefined;
  const explosion = new ExplosionController(
    camera,
    physics,
    arena,
    player,
    materialState,
    effects,
    audio,
    () => (explosionEffects ??= new ExplosionEffects(scene, assets.particles.smoke))
  );
  explosion.configure(settings.explosion, settings.reducedFlashes || settings.reducedEffects);
  explosion.setActive(settings.ability === 'explosion');
  let restorationCastAge = 10;
  let restorationCast: 'stop' | 'rewind' | 'repair' = 'stop';
  const time = new TimeManipulation(scene, physics, player, physicalCarry, arena, waterFlow, fireGrid,
    materialState, () => ({ ...settings.time, rewindEffects: settings.time.rewindEffects && !settings.reducedEffects }), (cue) => {
      restorationCast = cue === 'rewind' ? 'rewind' : 'stop';
      restorationCastAge = 0;
      audio.playRestorationCue(cue);
    });
  const matter = new MatterReconstruction(scene, physics, player, arena, materialState, waterFlow,
    () => settings.matter, (ok, mode) => {
      if (ok) { restorationCast = 'repair'; restorationCastAge = 0; }
      audio.playRestorationCue(!ok ? 'blocked' : mode === 'Disassembly' ? 'crumble' :
        mode === 'Reshaping' ? 'form' : mode === 'Structure' || mode === 'Field' ? 'brace' : 'repair');
    },
    () => settings.reducedEffects || settings.reducedFlashes || prefersReducedMotion.matches,
    (point, volume, kind) => effects.spawnLandingDust(point, volume, kind));
  const npcs = new NpcSystem(scene, physics, assets.characters);
  const clones = new ConsciousnessNetwork(scene, physics, assets.characters);
  const session = new PlayerSession();
  let nextPrune = 0;
  const factions = new Factions();
  let blockUntil = 0;
  let dodgeUntil = 0;
  let lastStrike = -10;
  let strikeCombo = 0;
  let damageFeedbackUntil = 0;
  let lastEncounterOutcome: ScenarioDirector['outcome'];
  const authorizePlayer = (technique: Technique, units: number, execute: (output: number) => boolean,
    sustainedSeconds?: number): boolean => {
    const result = executeTechnique({ caster: session.id, body: clones.activeKey, technique }, {
      authorized: session.defeatedAt === null && clones.activeBodyHp > 0, pool: session.pool, stats: session.stats,
      limited: session.rules.resources, clock: session.clock, units, sustainedSeconds,
    }, ({ output }) => execute(output));
    if (result === 'energy' || result === 'cooldown') {
      if (sustainedSeconds === undefined) audio.playBlocked();
      if (result === 'energy') casting.showFeedback('Not enough energy', 850);
    }
    return result === 'executed';
  };
  const powerGate = (technique: Technique) => (units = 1, sustainedSeconds?: number) => {
    let approved: number | undefined;
    authorizePlayer(technique, units, (output) => { approved = output; return true; }, sustainedSeconds);
    return approved;
  };
  const manifest = (count: number, spawn: () => number): number => {
    let spawned = 0;
    authorizePlayer('clones', count * .65 + .35, () => {
      spawned = spawn();
      return spawned > 0;
    });
    return spawned;
  };
  casting.authorize = (technique, units) => {
    let result: ReturnType<NonNullable<typeof casting.authorize>>;
    authorizePlayer(technique, units, (output) => {
      result = { output, source: { kind: 'cutting', attacker: clones.activeKey, faction: session.faction, technique } };
      return true;
    });
    return result;
  };
  casting.carveGround = (origin, branches, output) => {
    arena.editTerrain({
      x: origin.x, z: origin.z, radius: 8.3, deltaY: 0, safetyCollider: player.getCollider(),
      profile: (x, z) => {
        const dx = x - origin.x, dz = z - origin.z;
        let depth = 0;
        for (const direction of branches) {
          const distance = direction.x * dx + direction.z * dz;
          if (distance <= 1.05 || distance >= 8) continue;
          const side = Math.abs(dx * direction.z - dz * direction.x);
          depth = Math.max(depth, (1 - THREE.MathUtils.smoothstep(side, .06, .53)) * (1 - distance / 8));
        }
        return -depth * Math.min(.55, output * .33);
      },
    });
  };
  clones.settings = { ...settings.clones };
  const cloneEffects = new ShadowCloneEffects(scene);
  clones.onCloneRemoved = (id) => cloneEffects.removeMarker(id);
  cloneEffects.setMarkersVisible(settings.clones.showBodyMarkers);
  let cloneQHoldTimer: number | null = null;
  let cloneQDownAt = 0;
  let pendingDefeatBody: ActorKey | undefined;
  const hitControlled = (impulse: THREE.Vector3, damage: number): void => {
    if (clones.activeBodyHp <= 0 || player.phaseState === 'full' ||
        (activeAbility === 'limitless' && limitless.infinity) || session.clock < dodgeUntil) return;
    if (damage > 0 && session.clock < blockUntil) {
      const forward = player.getForwardVector();
      if ((forward.x * impulse.x + forward.z * impulse.z) < -.4) {
        if (session.useStamina(clones.activeKey, damage * .42)) {
          damage *= .25;
          impulse = impulse.clone().multiplyScalar(.30);
        } else {
          blockUntil = 0;
          session.meleeReadyAt = session.clock + .6;
        }
      }
    }
    player.applyExternalImpulse(impulse);
    clones.activeBodyHp = Math.max(0, clones.activeBodyHp - damage);
    if (damage > 0) {
      const now = performance.now();
      if (now >= damageFeedbackUntil) audio.playCombatCue(damage, impulse.length());
      damageFeedbackUntil = now + 210;
      player.reactToHit(damage);
    }
    if (clones.activeBodyHp === 0) pendingDefeatBody = clones.activeKey;
  };
  const actors = new ActorRegistry(physics.world, npcs, clones, () => ({
    key: clones.activeKey, id: clones.activeCloneId, kind: 'body', label: clones.activeBodyLabel,
    collider: player.getCollider(), pos: player.getCenterPos(), vel: player.getVelocity(), scale: player.scale,
    hp: clones.activeBodyHp, maxHp: clones.activeBodyMaxHp, frozen: false, faction: session.faction, stats: session.stats,
  }), hitControlled, { rules: () => session.rules, factions });
  npcs.selectTarget = (npc) => {
    let nearest;
    let distance = 24 ** 2;
    for (const target of actors.inRadius(npc.pos, 24, true)) {
      if (target.key === npc.key || target.hp <= 0 || target.frozen ||
        factions.relationship(npc.faction, target.faction ?? 'player') !== 'hostile') continue;
      const squared = target.pos.distanceToSquared(npc.pos);
      if (squared >= distance) continue;
      nearest = target;
      distance = squared;
    }
    return nearest;
  };
  npcs.resolveTarget = (key) => actors.get(key);
  npcs.onAttack = (npc, target, ranged) => {
    const origin = npc.pos.clone().add(new THREE.Vector3(0, .34 * npc.scale, 0));
    const direction = target.pos.clone().sub(origin);
    const distance = direction.length();
    direction.normalize();
    const sight = physics.world.castRay(new RAPIER.Ray(origin, direction), distance + .1, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, npc.collider);
    if (sight?.collider.handle !== target.collider.handle) return false;
    const source = { attacker: npc.key, faction: npc.faction };
    if (!ranged) {
      actors.hit(target, direction.multiplyScalar(6 * npc.stats.strength).add(new THREE.Vector3(0, 1.3, 0)),
        16 * npc.stats.strength, origin, { ...source, kind: 'impact', technique: 'strike' });
      audio.playCollisionImpact(4.4, 'wood', 0, player.getCenterPos().distanceTo(origin));
      return true;
    }
    return executeTechnique({ caster: npc.key, body: npc.key, technique: 'dismantle' }, {
      authorized: npc.hp > 0 && !npc.frozen, pool: npc.pool, stats: npc.stats, clock: npcs.clock, limited: true,
    }, ({ output }) => casting.castFromActor(origin, direction, TECHNIQUES.dismantle.range, output,
      TECHNIQUES.dismantle.damage, { ...source, kind: 'cutting', technique: 'dismantle' })) === 'executed';
  };
  physics.actors = actors;
  player.flightDestruction = () => session.preset === 'creative' ? settings.flightDestruction : 1;
  player.onFlightCollision = (lostSpeed, speed) => {
    if (!session.rules.playerDamage) return;
    const damage = Math.min(52, (lostSpeed - 12) * .72 + Math.max(0, speed - 40) * .12);
    const actor = actors.get(clones.activeKey);
    if (actor) actors.hit(actor, new THREE.Vector3(), damage, undefined, { kind: 'environment' });
  };
  time.actors = npcs;
  time.network = clones;
  time.session = session;
  time.portals = portals;
  time.quietLocalEffects = () => settings.reducedEffects || settings.reducedFlashes || prefersReducedMotion.matches;
  time.onRestore = () => {
    pendingDefeatBody = undefined;
    blockUntil = dodgeUntil = 0;
    lastStrike = -10;
    nextPrune = 0;
    if (clones.activeBodyHp > 0) session.defeatedAt = null;
  };
  npcs.spawnResidents();
  const noImpulse = new THREE.Vector3();
  physics.stepWorldSystems = (dt) => {
    if (time.stopped || time.rewinding) return;
    const actorPortals = activeAbility !== 'intangibility' ? portals : undefined;
    const playerPos = player.getCenterPos();
    session.update(dt, clones.activeKey);
    if (session.rules.resources && session.defeatedAt === null) {
      if (activeAbility === 'flight' && player.flight.active &&
        powerGate('flight')(1 + Math.min(2, player.flight.speed / CONFIG.flight.cruiseSpeed), dt) === undefined) player.toggleFlight();
      if (activeAbility === 'super-speed' && player.superSpeed.perception.isSlowed() &&
        powerGate('super-speed')(1, dt) === undefined) player.superSpeed.perception.toggle(settings.superSpeed);
      if (activeAbility === 'limitless' && limitless.infinity && powerGate('infinity')(1, dt) === undefined) limitless.toggleInfinity();
    }
    if (clones.activeBodyHp > 0) clones.activeBodyHp = Math.min(clones.activeBodyMaxHp, clones.activeBodyHp + session.stats.healthRegen * dt);
    npcs.lethal = session.rules.lethal;
    npcs.update(dt, playerPos, false, actorPortals);
    clones.update(dt, playerPos, player.getVelocity(), player.yaw, false, actorPortals);
    arena.stepDistrictWater(dt);
    if (fireGrid.getCellCount()) for (const actor of actors.inRadius(playerPos, CONFIG.world.size * 2, true)) {
      const flame = fireGrid.burningCellAt(actor.pos);
      if (flame) actors.hit(actor, noImpulse, 16 * dt, undefined, { kind: 'heat' });
    }
  };
  explosion.onBlastDetonated = (origin, radius, strength) => {
    actors.blast(origin, radius, strength);
    if (!settings.reducedEffects && !settings.reducedFlashes && !prefersReducedMotion.matches && radius >= 3) {
      const axis = player.getForwardVector().cross(new THREE.Vector3(0, 1, 0)).normalize();
      effects.spawnImpactDistortion(origin, axis, Math.min(.77, strength * radius * .048), 170);
    }
  };
  matter.onAreaHeal = (center, radius) => {
    const healed = actors.healInRadius(center, radius);
    if (clones.activeBodyHp > 0) session.defeatedAt = null;
    return healed;
  };
  matter.onMend = (actor) => actors.mendByContact(actor, session.faction, session.preset === 'creative');
  matter.authorizeContact = (commit) => authorizePlayer('matter', 1.15, commit);
  const spatialPan = new THREE.Vector3();
  const limitless = new LimitlessController(physics, player, arena, waterFlow, () => settings.limitless,
    (cue, point, strength) => {
      const distance = camera.position.distanceTo(point);
      audio.playSpatialCue(cue, distance, spatialPan.copy(point).project(camera).x * 0.62, strength);
      if ((cue === 'purple-launch' || cue === 'repulse') && settings.limitless.cameraShake &&
        !settings.reducedEffects && !settings.reducedFlashes && !prefersReducedMotion.matches) {
        effects.triggerFlightPressure(strength * 0.65 / (1 + distance * 0.12));
      }
    });
  teleport.authorize = (distance, passenger, commit) => authorizePlayer('teleport', .55 + distance / 35 + (passenger ? .55 : 0), commit);
  teleport.permitsPassenger = (actor) => actors.permitsContactBlink(actor, session.faction, session.preset === 'creative');
  swap.authorize = (commit) => authorizePlayer('swap', 1, commit);
  telekinesis.power = powerGate('telekinesis');
  fire.power = powerGate('fire');
  air.power = powerGate('air');
  earth.power = powerGate('earth');
  earth.authorizeConstruction = (commit, seconds) => authorizePlayer('earth', .4, commit, seconds);
  earth.creativeConstruction = () => session.preset === 'creative';
  water.power = powerGate('water');
  portals.power = powerGate('portals');
  size.power = powerGate('size');
  lightning.power = powerGate('lightning');
  explosion.power = powerGate('explosion');
  matter.power = powerGate('matter');
  limitless.power = powerGate('limitless');
  let limitlessEffects: LimitlessEffects | undefined;
  physics.setOnEntityRemoved((entityId) => {
    physicalCarry.handleEntityRemoved(entityId);
    swap.handleEntityRemoved(entityId);
    telekinesis.handleEntityRemoved(entityId);
    earth.handleEntityRemoved(entityId);
    portals.handleEntityRemoved(entityId);
    size.handleEntityRemoved(entityId);
    explosion.handleEntityRemoved(entityId);
  });

  let gameMode: 'start' | 'playing' | 'paused' = 'start';
  let activeAbility: ActiveAbility = settings.ability;
  let setup: ValleySetup = 'quiet';
  let photo = false;
  let capturePhoto = false;
  const photoPose = new THREE.Vector3();
  const photoRotation = new THREE.Quaternion();
  const photoAngles = new THREE.Euler(0, 0, 0, 'YXZ');
  let photoOriginalFov = settings.fov;
  const photoKeys = new Set<string>();
  const cameraBearing = new THREE.Vector3();
  const overhead = new THREE.Vector3(0,1,0);
  let sheltered = false;
  let lastShelterCheck = -1;
  let playAttempt = 0;
  let dragLook = false;
  let renderDirty = true;
  const lastRenderedPosition = new THREE.Vector3(Infinity,Infinity,Infinity);
  const lastRenderedRotation = new THREE.Quaternion();
  let lastRenderedFov = 0;
  let lastMenuScreen = '';
  const soundProjection = new THREE.Vector3();
  const presentImpact = (impact: ImpactCue): void => {
    const pan = soundProjection.copy(impact.position).project(camera).x * 0.65;
    audio.playFlightImpact(impact, pan, camera.position.distanceTo(impact.position));
    effects.spawnFlightImpact(impact);
    if (!settings.reducedEffects && impact.source !== 'debris' && impact.strength > 0.57
      && (impact.source === 'flight' || impact.outcome === 'fracture')) {
      flightEffects?.burst({ kind: 'impact', position: impact.position, direction: impact.normal, strength: impact.strength });
    }
    if (impact.collapsePositions.length) {
      audio.playStructuralCollapse();
      for (const point of impact.collapsePositions.slice(0, 6)) {
        actors.react(point, 10);
        effects.spawnLandingDust(point, 0.4, 'concrete');
      }
    }
  };

  const advanceSlashes = (dt: number): void => {
    if (!physics.hasTravelingSlashes || dt <= 0 || time.stopped || time.rewinding) return;
    const travel = physics.advanceTravelingSlashes(dt);
    for (const hit of travel.hits) {
      effects.spawnCutSeamAndDust(hit.capPoints, hit.seamSegments, hit.worldNormal, hit.slashDir, hit.kind, hit.centerPos);
      audio.playCutShear(hit.kind, soundProjection.copy(hit.centerPos).project(camera).x * .62,
        camera.position.distanceTo(hit.centerPos));
    }
    if (travel.collapsePositions.length) {
      audio.playStructuralCollapse();
      effects.triggerCollapseImpulse();
      for (const point of travel.collapsePositions) {
        actors.react(point, 10);
        effects.spawnLandingDust(point, .4, 'concrete');
      }
    }
    for (const partial of travel.partialHits) effects.spawnPartialMark(partial.points);
    if (activeAbility !== 'dismantle' || !casting.hasCastOnce) return;
    if (travel.budgetExceeded) casting.showFeedback('Too much loose debris for another cut', 1300);
    else if (travel.partialOnly) casting.showFeedback('Draw all the way across the target', 900);
  };

  const applySettings = (next: UserSettings): void => {
    if (next.character === 'adventurer' && assets.characters.adventurer.model === assets.characters.mage.model) {
      next = { ...next, character: 'mage' };
    }
    const previous = settings;
    settings = next;
    renderDirty = true;
    saveUserSettings(next);
    player.sensitivity = next.sensitivity;
    player.cameraMotion = motionIsReduced() ? 0 : next.cameraMotion;
    player.setOrbitDistance(next.cameraDistance);
    if (previous.preferredView !== next.preferredView) player.setViewMode(next.preferredView);
    effects.baseFov = next.fov;
    effects.reducedEffects = next.reducedEffects;
    effects.cameraMotion = player.cameraMotion;
    effects.bloomIntensity = next.bloomIntensity;
    if (previous.quality !== next.quality || previous.renderScale !== next.renderScale) effects.applyQuality(next.quality, next.renderScale);
    if (previous.quality !== next.quality || previous.environmentGraphics !== next.environmentGraphics) {
      arena.applyQuality(next.quality,next.environmentGraphics);
    }
    if (previous.character !== next.character) {
      player.selectCharacter(assets.characters[next.character]);
      effects.setCharacter(next.character);
      teleportEffects?.setCharacterAssets(assets.characters[next.character]);
      swapEffects?.setCharacterAssets(assets.characters[next.character]);
      portalEffects.setCharacterAssets(assets.characters[next.character]);
      characterStage.show(next.character, assets.characters[next.character]);
    }
    audio.setVolume(next.volume);
    audio.setMuted(next.muted);
    audio.setAmbienceVolume(next.ambience);
    audio.setEffectsVolume(next.effectsVolume);
    if (next.world !== previous.world) arena.environment.apply(next.world, next.world.timeMinutes !== previous.world.timeMinutes);
    player.updateSuperSpeedSettings(next.superSpeed, motionIsReduced());
    teleport.configure(next.reducedFlashes ? { ...next.teleport, reducedFlashes: true } : next.teleport);
    swap.configure(next.reducedFlashes ? { ...next.swap, reducedFlashes: true } : next.swap);
    telekinesis.configure(next.telekinesis);
    fire.configure(next.fire);
    air.configure(next.air);
    earth.configure(next.earth);
    water.configure(next.water);
    portals.configure(next.portals);
    size.configure(next.size);
    lightning.configure(next.lightning, next.reducedFlashes || next.reducedEffects);
    explosion.configure(next.explosion, next.reducedFlashes || next.reducedEffects);
    clones.settings = { ...next.clones };
    cloneEffects.setMarkersVisible(next.clones.showBodyMarkers);
    waterFlow.configure(next.water.localFlowEnabled, next.quality, next.water.effectIntensity);
    hud.setViewModeDisplay(player.viewMode);
    hud.setMuteDisplay(next.muted);
  };

  const requestLockAndPlay = (): void => {
    audio.unlock();
    player.setOverviewMode(false);
    player.syncCamera(0, 0, 1);
    const attempt = ++playAttempt;
    const blocked = () => {
      if (playAttempt !== attempt || gameMode !== 'playing' || dragLook || hud.cloneNetworkOpen ||
        document.pointerLockElement === renderer.domElement) return;
      pauseGame();
      hud.showLockPrompt();
    };
    if (!dragLook && document.pointerLockElement !== renderer.domElement) {
      try {
        const result = renderer.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
        result?.catch(blocked);
        window.setTimeout(blocked, 1200);
      } catch {
        queueMicrotask(blocked);
      }
    }
    gameMode = 'playing';
    hud.setMode('playing');
    hud.setViewModeDisplay(player.viewMode);
    audio.setAmbienceActive(activeAbility !== 'time' || !time.stopped);
  };

  const resetValley = (showFeedback = true): void => {
    time.reset(true);
    matter.reset();
    limitless.reset();
    limitlessEffects?.clear();
    audio.setSpatialLoop(0, 0, false);
    restorationCastAge = 10;
    if (gameMode === 'playing') audio.setAmbienceActive(true);
    placement.cancel();
    hud.setPlacement();
    casting.cancelFocus();
    casting.reset();
    teleport.reset();
    swap.reset();
    telekinesis.reset();
    fire.reset();
    air.reset();
    earth.reset();
    water.reset();
    waterFlow.reset();
    water.setActive(activeAbility === 'water');
    portals.reset();
    portals.setActive(activeAbility === 'portals');
    size.reset(true);
    size.setActive(activeAbility === 'size');
    lightning.reset();
    lightning.setActive(activeAbility === 'lightning');
    explosion.reset();
    explosion.setActive(activeAbility === 'explosion');
    fireGrid.reset();
    materialState.reset();
    phase.reset();
    spectralEffects.clear();
    physicalCarry.reset(true);
    player.setCarryState('none', null, undefined);
    hud?.clearCarryUi();
    effects.clearAll();
    flightEffects?.clear();
    speedEffects?.clear();
    teleportEffects?.clear();
    swapEffects?.clear();
    audio.setFlightWind(0);
    audio.setPerceptionLevel(0);
    physics.clearAllSliceables();
    npcs.dismissAll();
    clones.reset();
    scenarios.abandon();
    session.reset();
    nextPrune = 0;
    clones.activeBodyHp = clones.activeBodyMaxHp = session.stats.maxHealth;
    npcs.clock = 0;
    blockUntil = dodgeUntil = 0;
    pendingDefeatBody = undefined;
    cloneEffects.clear();
    hud.closeCloneNetwork();
    arena.resetTerrain();
    arena.spawnProps();
    placement.buildSetup(setup, getTerrainHeight);
    player.reset();
    physics.refreshSceneQueries();
    npcs.spawnResidents();
    physics.resetAccumulator();
    physics.setTimeScale(1.0);
    physics.setDefaultTimestep();
    if (showFeedback) hud.showSessionNotice('World reset', 'confirmation');
  };

  const exitToMenu = (screen: FrontScreen): void => {
    if (hud.cloneNetworkOpen) hud.closeCloneNetwork();
    if (clones.isObserving) clones.stopObserve();
    audio.setAmbienceActive(false);
    if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
    player.setOverviewMode(true);
    gameMode = 'start';
    hud.setMode('start', screen);
  };

  const resetBodyActions = (): void => {
    casting.reset();
    teleport.reset();
    swap.suspend();
    telekinesis.reset();
    fire.reset();
    air.reset();
    earth.reset();
    water.releaseReserve();
    water.reset();
    lightning.reset();
    explosion.suspend();
    limitless.reset();
    matter.reset();
    if (player.flight.active) player.toggleFlight();
    player.setCarryState('none', null, undefined);
    player.setElementalPose(undefined);
  };

  const respawnPlayer = (): void => {
    player.reset(player.safeSpawn());
    clones.activeBodyHp = clones.activeBodyMaxHp;
    portals.resetPlayerTransit();
    session.defeatedAt = null;
    session.refill(clones.activeKey);
    blockUntil = dodgeUntil = 0;
    hud.showSessionNotice('Returned to spawn', 'world');
  };
  const refillResources = () => {
    clones.activeBodyHp = clones.activeBodyMaxHp;
    session.refill(clones.activeKey);
    session.defeatedAt = null;
  };
  const scenarios = new ScenarioDirector(npcs, session, refillResources);
  time.scenarios = scenarios;

  const applyBodyTransfer = (transfer: TransferResult, succession = false): void => {
    player.setScale(transfer.newScale, 'center');
    player.teleportPose(transfer.newPos, {
      supported: transfer.grounded,
      surfaceNormal: new THREE.Vector3(0, 1, 0),
      preserveMomentum: false,
      overrideVelocity: transfer.newVel,
    });
    player.setYawPitch(transfer.newYaw, player.pitch);
    portals.resetPlayerTransit(transfer.portalTrack);
    if (settings.clones.transitionEffects) {
      cloneEffects.spawnTransferPulse(transfer.prevPos, succession ? 0xff6666 : 0x6f8ba6);
      cloneEffects.spawnTransferPulse(transfer.newPos, 0x91c6e0);
      cloneEffects.playActivePing(transfer.newPos);
    }
    audio.playInterfaceCue(true);
  };

  const selectAbility = (ability: ActiveAbility): void => {
    if (clones.isObserving) clones.stopObserve();
    if (hud.cloneNetworkOpen) hud.closeCloneNetwork();
    if (activeAbility !== ability) {
      if (activeAbility === 'water') water.releaseReserve();
      if (activeAbility === 'time') time.leaveMode();
      matter.reset();
      limitless.reset();
      limitlessEffects?.clear();
      spectralEffects.clear();
      flightEffects?.clear();
      speedEffects?.clear();
      teleportEffects?.clear();
      swapEffects?.clear();
      effects.clearAll(true);
      audio.setSpatialLoop(0, 0, false);
      audio.setFlightWind(0);
      audio.setPerceptionLevel(0);
      if (player.flight.active) player.toggleFlight();
      restorationCastAge = 10;
    }
    activeAbility = ability;
    casting.cancelFocus();
    casting.reset();
    teleport.configure(settings.reducedFlashes ? { ...settings.teleport, reducedFlashes: true } : settings.teleport);
    teleport.reset();
    swap.configure(settings.reducedFlashes ? { ...settings.swap, reducedFlashes: true } : settings.swap);
    swap.suspend();
    telekinesis.configure(settings.telekinesis);
    telekinesis.reset();
    fire.configure(settings.fire);
    fire.reset();
    air.configure(settings.air);
    air.reset();
    earth.configure(settings.earth);
    earth.reset();
    water.configure(settings.water);
    water.reset();
    water.setActive(ability === 'water');
    portals.configure(settings.portals);
    portals.suspend();
    portals.setActive(ability === 'portals');
    size.configure(settings.size);
    size.reset(false);
    size.setActive(ability === 'size');
    lightning.configure(settings.lightning, settings.reducedFlashes || settings.reducedEffects);
    lightning.reset();
    lightning.setActive(ability === 'lightning');
    explosion.configure(settings.explosion, settings.reducedFlashes || settings.reducedEffects);
    explosion.suspend();
    explosion.setActive(ability === 'explosion');
    player.setCarryState('none', null, undefined);
    player.setElementalPose(undefined);
    hud.clearCarryUi();
    if (ability === 'water') waterFlow.refreshObstacles();
    physics.setTimeScale(1.0);
    physics.setDefaultTimestep();
    physics.resetAccumulator();
    player.setSuperSpeedMode(
      ability === 'super-speed',
      settings.superSpeed,
      motionIsReduced()
    );
    hud.setAbility(ability);
  };

  const hud = new HudManager(appRoot, renderer.domElement, settings, {
    onEnterValley: (ability) => {
      if (ability !== activeAbility) {
        if (activeAbility === 'time' && !time.canExitSafely()) {
          hud.showSessionNotice('Clear overlaps around frozen objects before switching abilities.');
          return;
        }
        if (activeAbility === 'intangibility' && !phase.leave(settings.phase)) {
          hud.showSessionNotice('Return to clear space and materialize before switching abilities.');
          return;
        }
        if (physicalCarry.isHolding() && !physicalCarry.tryDrop(player.getHorizVel(),
            activeAbility === 'super-speed' && player.superSpeed.perception.isSlowed(), false,
            player.getCollider(), player.getBody())) {
          hud.showSessionNotice('Move the carried object clear before switching abilities.');
          return;
        }
        if (activeAbility === 'size' && !size.tryRestorePlayerScaleOnExit()) {
          hud.showSessionNotice('Move into open space to restore your size before switching abilities.');
          return;
        }
        selectAbility(ability);
      }
      hud.setSelectedAbility(ability);
      settings.ability = ability;
      saveUserSettings(settings);
      requestLockAndPlay();
    },
    onReturnToSpawn: (point, label) => {
      physics.refreshSceneQueries();
      const spawn = player.safeSpawn(point ? [point[0], point[1]] : undefined);
      if (!spawn) {
        hud.showSessionNotice(label ? 'The arrival area is blocked.' : 'Clear the staging area before returning to spawn.');
        return;
      }
      if (physicalCarry.isHolding() && !physicalCarry.tryDrop(new THREE.Vector3(),
          activeAbility === 'super-speed' && player.superSpeed.perception.isSlowed(), false,
          player.getCollider(), player.getBody())) {
        hud.showSessionNotice('Move the carried object clear before returning to spawn.');
        return;
      }
      phase.reset();
      spectralEffects.clear();
      player.reset(spawn);
      if (point) player.setYawPitch(point[2], -.08);
      hud.showSessionNotice(label ? 'Arrived at ' + label : 'Returned to spawn', 'world');
      player.setSuperSpeedMode(activeAbility === 'super-speed', settings.superSpeed, motionIsReduced());
      physics.refreshSceneQueries();
      requestLockAndPlay();
    },
    onResume: requestLockAndPlay,
    onPlayWithoutCapture: () => { dragLook = true; requestLockAndPlay(); },
    onInterfaceActivate: (primary) => audio.playInterfaceCue(primary),
    onClearLocalProps: () => {
      const count = placement.clearNearby(player.getCenterPos(), 24);
      hud.showSessionNotice(count ? `Cleared ${count} placed item${count === 1 ? '' : 's'}` : 'No placed items nearby', 'confirmation');
    },
    onReset: () => {
      resetValley();
      requestLockAndPlay();
    },
    onExitToMenu: exitToMenu,
    onSettingsChanged: applySettings,
    onPreviewRotate: (dx, dy) => characterStage.rotate(dx, dy),
    onPreviewZoom: (amount) => characterStage.changeZoom(amount),
    onPlace: (choice) => { placement.begin(choice); requestLockAndPlay(); },
    onSetup: (next) => { setup = next; resetValley(); requestLockAndPlay(); },
    onPhoto: (next) => {
      if (next) {
        photoPose.copy(camera.position);
        photoRotation.copy(camera.quaternion);
        photoOriginalFov = camera.fov;
        photoAngles.setFromQuaternion(camera.quaternion, 'YXZ');
        effects.setViewmodelVisible(false);
      } else {
        camera.position.copy(photoPose);
        camera.quaternion.copy(photoRotation);
        camera.fov = photoOriginalFov;
        camera.updateProjectionMatrix();
      }
      photo = next;
      photoKeys.clear();
    },
    onPhotoCapture: () => { capturePhoto = true; },
    currentMinute: () => arena.environment.minute,
    setWorldTime: (minute) => {
      arena.environment.minute = minute;
      renderDirty = true;
    },
    onNpcAction: (action) => {
      const pPos = player.getCenterPos();
      if (action.type === 'spawn-op') npcs.spawnNearPlayer(pPos, player.yaw, 1, 'adventurer');
      else if (action.type === 'spawn-surv') npcs.spawnNearPlayer(pPos, player.yaw, 1, 'mage');
      else if (action.type === 'spawn-trio') npcs.spawnNearPlayer(pPos, player.yaw, 3);
      else if (action.type === 'spawn-hostile') npcs.spawnNearPlayer(pPos, player.yaw, 3, undefined, 'hostile');
      else if (action.type === 'spawn-target') npcs.spawnNearPlayer(pPos, player.yaw, 1, undefined, 'target');
      else if (action.type === 'populate') {
        npcs.dismissAll();
        npcs.spawnResidents();
      }
      else if (action.type === 'cmd-wander') npcs.setAllBehavior('wander');
      else if (action.type === 'cmd-follow') npcs.setAllBehavior('follow');
      else if (action.type === 'cmd-stand') npcs.setAllBehavior('stand');
      else if (action.type === 'cmd-waypoint') {
        const wp = hud.getWaypoint();
        const tx = wp ? wp[0] : pPos.x - Math.sin(player.yaw) * 14;
        const tz = wp ? wp[1] : pPos.z - Math.cos(player.yaw) * 14;
        npcs.setAllBehavior('move_to', new THREE.Vector3(tx, getTerrainHeight(tx, tz) + 0.9, tz));
      } else if (action.type === 'cmd-flee') npcs.triggerFleeTest(pPos);
      else if (action.type === 'revive-all') npcs.reviveAll();
      else if (action.type === 'dismiss-all') npcs.dismissAll();
      else if (action.type === 'reactive' && typeof action.value === 'boolean') npcs.reactiveToHazards = action.value;
      else if (action.type === 'invulnerable' && typeof action.value === 'boolean') npcs.invulnerable = action.value;
      else if (action.type === 'aggression' && typeof action.value === 'boolean') npcs.aggression = action.value;
      else if (action.type === 'durability' && typeof action.value === 'number') npcs.setDurability(action.value);
      else if (action.type === 'cap' && typeof action.value === 'number') npcs.setMaxCount(action.value);
      hud.updateNpcStatus(npcs.getSnapshot());
    },
    onCloneAction: (action) => {
      const pPos = player.getCenterPos();
      const hpFrac = clones.activeBodyHp / Math.max(1, clones.activeBodyMaxHp);
      if (action.type === 'manifest') {
        const count = action.count ?? settings.clones.defaultSummonCount;
        const spawned = manifest(count, () => clones.manifest(pPos, player.yaw, hpFrac, player.scale, settings.character,
          count, count > 1 ? 'arc' : 'line'));
        if (spawned > 0 && settings.clones.transitionEffects) {
          for (const c of clones.clones.values()) {
            if (c.pos.distanceTo(pPos) < 10) cloneEffects.spawnManifestSmoke(c.pos, c.scale);
          }
          audio.playInterfaceCue(true);
        }
      } else if (action.type === 'inhabit') {
        if (clones.requestInhabit(action.id)) {
          hud.closeCloneNetwork();
          requestLockAndPlay();
        }
      } else if (action.type === 'exchange') {
        if (clones.requestExchange(action.id)) {
          hud.closeCloneNetwork();
          requestLockAndPlay();
        }
      } else if (action.type === 'observe') {
        if (clones.beginObserve(action.id)) {
          hud.closeCloneNetwork();
          requestLockAndPlay();
        }
      } else if (action.type === 'stop-observe') {
        clones.stopObserve();
      } else if (action.type === 'sleep') {
        clones.sleepClone(action.id);
      } else if (action.type === 'awaken') {
        clones.awakenClone(action.id);
      } else if (action.type === 'sleep-all') {
        clones.sleepAll();
      } else if (action.type === 'awaken-all') {
        clones.awakenAll();
      } else if (action.type === 'recall') {
        clones.recallClone(action.id, pPos);
      } else if (action.type === 'recall-all') {
        clones.recallAll(pPos, player.yaw, settings.clones.recallInstant);
      } else if (action.type === 'rejoin') {
        const target = clones.clones.get(action.id);
        const pos = target?.pos.clone();
        if (clones.rejoin(action.id) && pos && settings.clones.transitionEffects) {
          cloneEffects.spawnDismissSmoke(pos, target?.scale ?? 1);
        }
      } else if (action.type === 'rejoin-all') {
        if (settings.clones.transitionEffects) {
          for (const c of clones.clones.values()) cloneEffects.spawnDismissSmoke(c.pos, c.scale);
        }
        clones.rejoinAll();
      } else if (action.type === 'reserve') {
        clones.designateReserve(clones.reserveCloneId === action.id ? null : action.id);
      } else if (action.type === 'intent') {
        clones.assignIntent(action.id, action.intent);
      } else if (action.type === 'sync') {
        clones.toggleSyncClone(action.id);
      } else if (action.type === 'select') {
        clones.selectClone(action.id);
      } else if (action.type === 'close-network') {
        requestLockAndPlay();
      }
      hud.updateCloneRosterOverlay(clones.getHudSnapshot(pPos, performance.now()), activeAbility === 'clones');
    },
  });

  hud.setAbility(activeAbility);
  hud.setMode('start');
  const refreshDirector = () => foundationUi.updateActors(npcs.npcs.values(), time.hasCheckpoint, !!scenarios.current);
  const foundationUi = new FoundationUi(appRoot.querySelector<HTMLElement>('.hud-layer')!, session, {
    start: (id, options) => {
      if (!scenarios.start(id, options, player.getCenterPos(), player.yaw)) return scenarios.message;
      refreshDirector();
      requestLockAndPlay();
      return 'Scenario started';
    },
    restart: () => {
      if (!scenarios.restart()) return scenarios.message || 'Choose a scenario first';
      refreshDirector();
      requestLockAndPlay();
      return 'Scenario restarted';
    },
    abandon: () => {
      scenarios.abandon();
      if (session.defeatedAt !== null) respawnPlayer();
      refreshDirector();
      return 'Scenario ended';
    },
    refill: () => { refillResources(); return 'Health, energy and stamina restored'; },
    playerHealth: (health) => {
      session.configureStats({ maxHealth: health });
      clones.activeBodyHp *= health / clones.activeBodyMaxHp;
      clones.activeBodyMaxHp = health;
    },
    save: () => {
      const saved = time.saveCheckpoint(player.phaseState === 'solid');
      refreshDirector();
      return saved ? 'Checkpoint saved' : 'Resume time, put down held objects and return to solid form';
    },
    restore: () => {
      if (physicalCarry.isHolding() || player.phaseState !== 'solid') return 'Put down held objects and return to solid form';
      if (!time.restoreCheckpoint()) return 'Checkpoint unavailable. Resume time or save a new checkpoint.';
      resetBodyActions();
      refreshDirector();
      renderDirty = true;
      return 'Checkpoint restored';
    },
    director: (action, id, options, faction, behavior, scale) => {
      const actor = npcs.getById(id);
      const stats = normalizeStats({ maxHealth: options.health, maxEnergy: options.energy });
      if (action === 'spawn') {
        const group = npcs.spawnGroup(player.getCenterPos(), player.yaw, options.count, {
          role: faction === 'player' ? 'friendly' : faction === 'neutral' ? 'target' : 'hostile',
          faction, behavior, scale, stats, technique: options.technique, difficulty: options.difficulty,
        });
        refreshDirector();
        return group.length ? `Spawned ${group.length} of ${options.count} actors` : 'No clear spawn position or actor limit reached';
      }
      if (!actor) return 'Select an actor';
      let message: string;
      if (action === 'remove') {
        npcs.removeNpc(id);
        message = 'Actor removed';
      } else if (action === 'duplicate') {
        const group = npcs.spawnGroup(player.getCenterPos(), player.yaw, 1, {
          archetype: actor.archetype, role: actor.role, faction: actor.faction, behavior: actor.baseBehavior,
          scale: actor.scale, stats: actor.stats, technique: actor.technique, difficulty: actor.difficulty,
        });
        message = group.length ? 'Actor duplicated' : 'No clear spawn position or actor limit reached';
      } else {
        if (!npcs.setNpcScale(id, scale)) return 'There is insufficient clearance for that scale';
        actor.faction = faction;
        actor.behavior = actor.baseBehavior = behavior;
        actor.moveTarget = null;
        actor.wanderTimer = 0;
        actor.target = undefined;
        actor.decisionIn = 0;
        actor.technique = options.technique;
        actor.difficulty = options.difficulty;
        actor.hp *= stats.maxHealth / actor.maxHp;
        actor.maxHp = stats.maxHealth;
        actor.pool.energy *= stats.maxEnergy / actor.stats.maxEnergy;
        actor.stats = stats;
        message = 'Actor updated';
      }
      refreshDirector();
      renderDirty = true;
      return message;
    },
  });

  const pauseGame = (): void => {
    if (gameMode !== 'playing') return;
    time.cancelPreview();
    matter.abort();
    limitless.cancelAim();
    audio.setSpatialLoop(0, 0, false);
    placement.cancel();
    hud.setPlacement();
    casting.suspend();
    teleport.suspend();
    swap.suspend();
    physicalCarry.cancelCharge();
    effects.setFocusOrigin();
    player.clearInput();
    player.freezeInterpolation();
    physics.resetAccumulator();
    if (activeAbility === 'flight') {
      player.flight.events.length = 0;
      flightEffects?.clear();
      effects.clearAll(true);
      audio.setFlightWind(0);
    } else if (activeAbility === 'super-speed') {
      player.superSpeed.events.length = 0;
      audio.setFlightWind(0);
    } else if (activeAbility === 'teleport') {
      teleportEffects?.clear();
      effects.clearAll(true);
    } else if (activeAbility === 'swap') {
      swapEffects?.clear();
      effects.clearAll(true);
    } else if (activeAbility === 'intangibility') {
      phase.suspend();
      audio.setFlightWind(0);
    } else if (activeAbility === 'telekinesis') {
      telekinesis.suspend();
    } else if (activeAbility === 'fire') {
      fire.suspend();
    } else if (activeAbility === 'air') {
      air.suspend();
    } else if (activeAbility === 'earth') {
      earth.suspend();
    } else if (activeAbility === 'water') {
      water.suspend();
    } else if (activeAbility === 'portals') {
      portals.suspend();
    } else if (activeAbility === 'size') {
      size.suspend();
    } else if (activeAbility === 'lightning') {
      lightning.suspend();
    } else if (activeAbility === 'explosion') {
      explosion.suspend();
    }
    if (hud.cloneNetworkOpen) hud.closeCloneNetwork();
    if (clones.isObserving) clones.stopObserve();
    audio.setAmbienceActive(false);
    gameMode = 'paused';
    hud.setMode('paused');
  };

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === renderer.domElement;
    if (!locked && !dragLook && gameMode === 'playing' && !hud.cloneNetworkOpen) {
      pauseGame();
    }
  });

  window.addEventListener('blur', pauseGame);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseGame();
  });

  window.addEventListener('resize', () => {
    renderDirty = true;
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    effects.onResize(w, h);
    casting.setViewport(w, h);
  });

  const interactionOrigin = new THREE.Vector3();
  const interactionDirection = new THREE.Vector3();
  const interactionEye = new THREE.Vector3();
  let nextThreatSample = 0;
  const aimAtDoor = () => {
    const district = arena.district?.expansion;
    if (!district || physicalCarry.isHolding() || time.stopped || time.rewinding ||
      activeAbility === 'intangibility' || clones.isObserving || casting.state === 'FOCUS') return;
    player.getCameraOriginAndDir(interactionOrigin, interactionDirection);
    player.getEyePosition(interactionEye);
    return district.doorInReach(interactionOrigin, interactionDirection, interactionEye, player.getCollider());
  };
  let interactLabel = '';
  let interactUntil = 0;

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    const code = gameMode === 'playing' ? logicalKey(e.code, settings.bindings) : e.code;
    if (!code) return;
    if (!e.repeat && hud.quickWheelOpen && code === 'Tab' && !e.shiftKey && e.target === document.body) {
      e.preventDefault();
      requestLockAndPlay();
      return;
    }
    const slot = /^Digit([1-6])$/.exec(code);
    if (!e.repeat && slot && !hud.cloneNetworkOpen && (hud.quickWheelOpen || (gameMode === 'playing' && e.altKey))) {
      e.preventDefault();
      hud.useQuickSlot(Number(slot[1]) - 1);
      return;
    }
    if (!e.repeat && gameMode === 'playing' && code === 'Tab' && !placement.active && !hud.cloneNetworkOpen) {
      e.preventDefault();
      hud.advanceControlsGuide('wheel');
      pauseGame();
      hud.showQuickWheel();
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
      return;
    }
    if (gameMode !== 'playing') {
      if (code === 'Escape' && !e.repeat) hud.back();
      else if (photo && ['KeyW','KeyA','KeyS','KeyD','Space','ControlLeft','ControlRight','ShiftLeft'].includes(code)) {
        e.preventDefault();
        photoKeys.add(code);
      }
      return;
    }
    if (placement.active) {
      if (code === 'Escape' && !e.repeat) { placement.cancel(); hud.setPlacement(); }
      if (code === 'BracketLeft' || code === 'BracketRight') placement.rotate(code === 'BracketLeft' ? -1 : 1);
      return;
    }

    if (code === 'KeyM' && !e.repeat) {
      const muted = audio.toggleMute();
      settings.muted = muted;
      saveUserSettings(settings);
      hud.setMuteDisplay(muted);
      return;
    }

    if (code === 'KeyF' && !e.repeat) {
      hud.toggleDebug();
      return;
    }

    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      ((activeAbility === 'flight' || activeAbility === 'super-speed' || activeAbility === 'teleport' || activeAbility === 'swap' || activeAbility === 'intangibility' || activeAbility === 'telekinesis' || activeAbility === 'fire' || activeAbility === 'air' || activeAbility === 'earth' || activeAbility === 'water' || activeAbility === 'portals' || activeAbility === 'size' || activeAbility === 'lightning' || activeAbility === 'explosion' || activeAbility === 'time' || activeAbility === 'matter') &&
        (code === 'ControlLeft' || code === 'ControlRight' || e.ctrlKey || code === 'AltLeft' || code === 'AltRight'))
    ) {
      e.preventDefault();
    }

    if (code === 'Escape') {
      if (hud.cloneNetworkOpen) {
        hud.closeCloneNetwork();
        requestLockAndPlay();
        return;
      }
      pauseGame();
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
      return;
    }

    if (session.defeatedAt !== null) {
      if (code === 'Backspace' && !e.repeat && session.rules.respawn === 'manual') {
        e.preventDefault();
        respawnPlayer();
      }
      return;
    }

    if (code === 'KeyN' && !e.repeat && (activeAbility === 'clones' || clones.clones.size > 0)) {
      if (hud.cloneNetworkOpen) {
        hud.closeCloneNetwork();
        requestLockAndPlay();
      } else {
        player.clearInput();
        hud.openCloneNetwork(clones.getHudSnapshot(player.getCenterPos(), performance.now()));
        if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
      }
      return;
    }

    if (hud.cloneNetworkOpen) return;
    if (!e.repeat) {
      if (code === 'KeyQ') hud.advanceControlsGuide('cast');
      else if (code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD' || code.startsWith('Arrow')) {
        hud.advanceControlsGuide('move');
      }
    }

    if (code === 'KeyV' && !e.repeat && !time.rewinding) {
      if (casting.state === 'FOCUS') {
        casting.cancelFocus();
      }
      const nextView = player.toggleViewMode();
      hud.setViewModeDisplay(nextView);
      return;
    }

    if (code === 'KeyR' && !e.repeat) {
      pauseGame();
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
      hud.confirmWorldReset();
      return;
    }

    if (activeAbility === 'time' && time.rewinding && code !== 'KeyX') return;

    if (code === 'KeyE' && !e.repeat) {
      const door = aimAtDoor();
      if (door) {
        const result = arena.district!.expansion.doorAction(door);
        const changed = result.endsWith('opened') || result.endsWith('closed');
        interactLabel = changed ? '' : result;
        interactUntil = changed ? 0 : performance.now() + 1200;
        if (changed) audio.playInterfaceCue(true);
        else audio.playBlocked();
        return;
      }
    }
    if ((code === 'KeyB' || code === 'KeyK') && !e.repeat && !time.stopped && !physicalCarry.isHolding() &&
      !clones.isObserving && activeAbility !== 'intangibility' && casting.state !== 'FOCUS') {
      const kick = code === 'KeyK';
      if (session.clock < session.meleeReadyAt || !session.useStamina(clones.activeKey, kick ? 21 : 11)) return;
      strikeCombo = !kick && session.clock - lastStrike < .72 ? (strikeCombo + 1) % 3 : 0;
      lastStrike = session.clock;
      session.meleeReadyAt = session.clock + (kick ? .72 : strikeCombo === 2 ? .46 : .31);
      player.getCameraOriginAndDir(interactionOrigin, interactionDirection);
      player.getEyePosition(interactionEye);
      const reach = (kick ? 2.35 : 1.73) * player.scale;
      const aimed = actors.raycastHit(interactionOrigin, interactionDirection, player.orbitDist + reach);
      player.triggerMeleeAnimation(kick);
      if (aimed && interactionEye.distanceTo(aimed.point) < reach) {
        const toward = aimed.point.clone().sub(interactionEye);
        const hit = actors.raycastHit(interactionEye, toward.clone().normalize(), toward.length() + .12);
        if (hit?.actor.key === aimed.actor.key) {
          const force = (kick ? 9 : 4.2 + strikeCombo) * session.stats.strength;
          actors.hit(hit.actor, toward.normalize().multiplyScalar(force).add(new THREE.Vector3(0, kick ? 2.1 : .85, 0)),
            (kick ? 29 : 14 + strikeCombo * 4) * session.stats.strength, interactionEye,
            { attacker: clones.activeKey, faction: session.faction, kind: 'impact', technique: kick ? 'kick' : 'punch' });
          audio.playCollisionImpact(5, 'wood', 0, interactionEye.distanceTo(hit.point));
        }
      }
      return;
    }
    if (!e.repeat && !time.stopped && !clones.isObserving && casting.state !== 'FOCUS') {
      if (code === 'KeyJ') {
        if (session.clock >= session.meleeReadyAt && session.useStamina(clones.activeKey, 4)) {
          blockUntil = session.clock + .55;
          player.triggerGuardAnimation();
          session.meleeReadyAt = session.clock + .30;
        }
        return;
      }
      if (code === 'KeyL') {
        if (player.isGrounded() && session.clock >= session.meleeReadyAt && session.useStamina(clones.activeKey, 23)) {
          const move = player.getForwardVector();
          move.y = 0;
          move.normalize().multiplyScalar(-8.5 * session.stats.movement);
          player.applyExternalImpulse(move);
          dodgeUntil = session.clock + .19;
          session.meleeReadyAt = session.clock + .52;
        }
        return;
      }
    }

    if (activeAbility === 'limitless' && (code === 'AltLeft' || code === 'AltRight')) e.preventDefault();
    if (activeAbility === 'limitless' && !e.repeat) {
      if (code === 'KeyX') {
        if (limitless.infinity || authorizePlayer('infinity', 1, () => true)) limitless.toggleInfinity();
        return;
      }
      if (code === 'KeyQ' || code === 'Digit1' || code === 'Digit2' || code === 'Digit3') {
        limitless.choose(code === 'Digit1' ? 'blue' : code === 'Digit2' ? 'red' : code === 'Digit3' ? 'purple' : undefined);
        return;
      }
      if (code === 'KeyE') limitless.cancelAim();
    }

    if (code === 'KeyT' && !e.repeat) {
      if (activeAbility === 'time' && time.stopped) return;
      const ok = arena.spawnFallingBlockNear(player.getFeetPosition(), player.getForwardVector());
      if (!ok) {
        if (activeAbility === 'teleport') teleport.showFeedback('Too many loose objects', 900);
        else if (activeAbility === 'swap') swap.showFeedback('Too many loose objects', 900);
        else casting.showFeedback('Too many loose objects', 900);
      }
      return;
    }

    if (activeAbility === 'intangibility' && !e.repeat) {
      if (code === 'KeyE' || code === 'KeyX') {
        phase.request(code === 'KeyE' ? 'interact' : 'preference');
        return;
      }
      if (code === 'KeyP') {
        pauseGame();
        if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
        hud.openPauseSettings();
        return;
      }
      if (code === 'KeyG') {
        exitToMenu('archive');
        return;
      }
    }

    if (code === 'KeyE' && !e.repeat && casting.state !== 'FOCUS' && activeAbility !== 'clones' &&
      (activeAbility !== 'telekinesis' || !telekinesis.isHolding())) {
      if (physicalCarry.isHolding()) {
        const placed = physicalCarry.tryPlace(player.getCollider(), player.getBody());
        if (!placed) {
          if (activeAbility === 'teleport') teleport.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'swap') swap.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'telekinesis') telekinesis.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'fire') fire.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'air') air.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'earth') earth.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'water') water.showFeedback('Not enough room to place this', 650, 'warn');
          else if (activeAbility === 'lightning') lightning.showFeedback('Not enough room to place this', 650);
          else if (activeAbility === 'explosion') explosion.showFeedback('Not enough room to place this', 650);
          else casting.showFeedback('Not enough room to place this', 650);
        }
      } else {
        physicalCarry.tryGrab(
          player.getCenterPos(),
          player.getFeetPosition().y,
          player.getCollider(),
          player.getBody(),
          player.yaw,
          player.pitch,
          player.viewMode
        );
      }
      return;
    }

    if (code === 'KeyG' && !e.repeat && activeAbility === 'teleport') {
      const altDown = e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight');
      teleport.onInstantBlink(altDown, physicalCarry.phase === 'charging_throw');
      return;
    }
    if (code === 'KeyY' && !e.repeat && activeAbility === 'teleport') {
      teleport.togglePassenger(e.shiftKey);
      return;
    }

    if ((code === 'BracketLeft' || code === 'BracketRight') && !e.repeat && activeAbility === 'teleport') {
      if (settings.teleport.airBlinkEnabled) {
        teleport.adjustAirDistance(code === 'BracketRight' ? 1 : -1);
      }
      return;
    }

    if ((code === 'BracketLeft' || code === 'BracketRight') && !e.repeat && activeAbility === 'portals' && !physicalCarry.isHolding()) {
      portals.adjustApertureSize(code === 'BracketRight' ? 1 : -1);
      return;
    }
    if ((code === 'BracketLeft' || code === 'BracketRight') && !e.repeat && activeAbility === 'size' && !physicalCarry.isHolding()) {
      size.stepScale(code === 'BracketRight' ? 1 : -1);
      return;
    }
    if ((code === 'BracketLeft' || code === 'BracketRight') && !e.repeat && activeAbility === 'explosion' && !physicalCarry.isHolding()) {
      explosion.adjustAirburstDistance(code === 'BracketRight' ? 1 : -1);
      return;
    }

    if ((code === 'BracketLeft' || code === 'BracketRight') && !e.repeat &&
      activeAbility === 'matter' && !physicalCarry.isHolding()) {
      matter.cycleTechnique(code === 'BracketRight' ? 1 : -1);
      return;
    }

    if (activeAbility === 'clones' && !e.repeat) {
      if (slot) {
        clones.selectByIndex(Number(slot[1]) - 1);
        return;
      }
      if (code === 'KeyH') {
        if (clones.isObserving) clones.requestInhabitFromObservation();
        else {
          const sel = clones.getSelectedOrFirstLivingId();
          if (sel !== null) clones.requestInhabit(sel);
        }
        return;
      }
      if (code === 'KeyX') {
        const sel = clones.getSelectedOrFirstLivingId();
        if (sel !== null) clones.requestExchange(sel);
        return;
      }
      if (code === 'KeyO') {
        if (clones.isObserving) clones.stopObserve();
        else {
          const sel = clones.getSelectedOrFirstLivingId();
          if (sel !== null) clones.beginObserve(sel);
        }
        return;
      }
      if (code === 'KeyZ') {
        if (clones.previousCloneId !== null) clones.requestInhabit(clones.previousCloneId);
        return;
      }
      if ((code === 'BracketLeft' || code === 'BracketRight') && clones.isObserving) {
        clones.cycleObserve(code === 'BracketRight' ? 1 : -1);
        return;
      }
    }

    if (code === 'KeyQ') {
      if (activeAbility === 'time' && !e.repeat) {
        if (time.stopped || authorizePlayer('time', 1, () => true)) time.toggleStop();
        audio.setAmbienceActive(!time.stopped);
      } else if (activeAbility === 'matter' && !e.repeat && !physicalCarry.isHolding()) matter.pressArea(e.shiftKey);
      else if (activeAbility === 'dismantle') {
        if (e.altKey) { if (!e.repeat && !physicalCarry.isHolding()) casting.castSlashForm(performance.now()); }
        else casting.onKeyDownQ(performance.now(), e.repeat);
      }
      else if (activeAbility === 'flight' && !e.repeat) {
        if (player.flight.active || authorizePlayer('flight', 1, () => true)) player.toggleFlight();
      }
      else if (activeAbility === 'intangibility' && !e.repeat) {
        if (player.phaseState !== 'solid' || authorizePlayer('intangibility', 1, () => true)) phase.request('toggle');
      }
      else if (activeAbility === 'super-speed' && !e.repeat) {
        if (player.superSpeed.perception.isSlowed() || authorizePlayer('super-speed', 1, () => true)) {
          player.superSpeed.perception.toggle(settings.superSpeed);
        }
      } else if (activeAbility === 'teleport') {
        teleport.onKeyDownQ(performance.now(), e.repeat, physicalCarry.phase === 'charging_throw');
      } else if (activeAbility === 'swap') {
        swap.onKeyDownQ(performance.now(), e.repeat, physicalCarry.phase === 'charging_throw');
      } else if (activeAbility === 'telekinesis') {
        telekinesis.onKeyDownQ(performance.now(), e.repeat);
      } else if (activeAbility === 'fire') {
        fire.onKeyDownQ(performance.now(), e.repeat);
      } else if (activeAbility === 'air') {
        air.onKeyDownQ(performance.now(), e.repeat);
      } else if (activeAbility === 'earth') {
        earth.onKeyDownQ(performance.now(), e.repeat, e.altKey);
      } else if (activeAbility === 'water') {
        water.onKeyDownQ(performance.now(), e.repeat);
      } else if (activeAbility === 'portals' && !e.repeat) {
        portals.togglePlacementMode();
      } else if (activeAbility === 'size' && !e.repeat) {
        size.toggleTargetMode();
      } else if (activeAbility === 'lightning') {
        lightning.onKeyDownQ(performance.now(), e.repeat);
      } else if (activeAbility === 'explosion') {
        if ((e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight')) && !e.repeat) {
          explosion.toggleAirburstMode();
        } else {
          explosion.onKeyDownQ(performance.now(), e.repeat);
        }
      } else if (activeAbility === 'clones' && !e.repeat) {
        if (e.shiftKey) {
          clones.recallAll(player.getCenterPos(), player.yaw, settings.clones.recallInstant);
        } else {
          cloneQDownAt = performance.now();
          if (cloneQHoldTimer !== null) window.clearTimeout(cloneQHoldTimer);
          cloneQHoldTimer = window.setTimeout(() => {
            cloneQHoldTimer = null;
            if (gameMode === 'playing' && activeAbility === 'clones') {
              const hpFrac = clones.activeBodyHp / Math.max(1, clones.activeBodyMaxHp);
              const n = Math.max(2, Math.min(3, settings.clones.maxClones - clones.clones.size));
              const spawned = manifest(n, () =>
                clones.manifest(player.getCenterPos(), player.yaw, hpFrac, player.scale, settings.character, n, 'arc'));
              if (spawned > 0 && settings.clones.transitionEffects) {
                for (const c of clones.clones.values()) {
                  if (c.pos.distanceTo(player.getCenterPos()) < 10) cloneEffects.spawnManifestSmoke(c.pos, c.scale);
                }
                audio.playInterfaceCue(true);
              }
            }
          }, 240);
        }
      }
      return;
    }

    if (code === 'KeyX' && activeAbility === 'dismantle' && e.altKey && !e.repeat) {
      casting.cycleOmniCount();
      return;
    }

    if (code === 'KeyX' && (activeAbility === 'time' || activeAbility === 'matter')) {
      if (!e.repeat) {
        if (activeAbility === 'time') {
          if (e.altKey) authorizePlayer('time', 1.15, () => time.rewindPersonal());
          else if (e.shiftKey) authorizePlayer('time', .85, () => time.rewindObject());
          else time.cancelOrThaw();
          audio.setAmbienceActive(!time.stopped);
        } else matter.cycleMode(e.shiftKey ? -1 : 1);
      }
      return;
    }

    if (code === 'KeyX' && activeAbility === 'swap') {
      swap.onKeyDownX(e.repeat, physicalCarry.phase === 'charging_throw');
      return;
    }

    if (code === 'KeyX' && activeAbility === 'telekinesis' && !e.repeat) {
      if (e.altKey && telekinesis.isHolding()) telekinesis.cycleFormation();
      else if (!physicalCarry.isHolding()) telekinesis.toggleMode();
      return;
    }

    if (code === 'KeyX' && activeAbility === 'fire') {
      fire.onKeyDownX(e.repeat);
      return;
    }

    if (code === 'KeyX' && activeAbility === 'air') {
      air.onKeyDownX(e.repeat);
      return;
    }

    if (code === 'KeyX' && activeAbility === 'earth') {
      earth.onKeyDownX(e.repeat);
      return;
    }

    if (code === 'KeyX' && activeAbility === 'water') {
      water.onKeyDownX(e.repeat);
      return;
    }

    if (code === 'KeyX' && activeAbility === 'portals' && !e.repeat) {
      portals.closePair();
      return;
    }

    if (code === 'KeyX' && activeAbility === 'size' && !e.repeat) {
      size.restoreTarget();
      return;
    }

    if (code === 'KeyX' && activeAbility === 'lightning') {
      lightning.onKeyDownX(e.repeat);
      return;
    }

    if (code === 'KeyX' && activeAbility === 'explosion') {
      const mod = e.shiftKey || e.altKey || player.hasKey('ShiftLeft') || player.hasKey('ShiftRight');
      explosion.onKeyDownX(e.repeat, mod);
      return;
    }

    if (code === 'KeyZ' && activeAbility === 'swap') {
      swap.onKeyDownZ(e.repeat, physicalCarry.phase === 'charging_throw');
      return;
    }

    player.setKey(code, true);
  });

  window.addEventListener('keyup', (e: KeyboardEvent) => {
    const code = gameMode === 'playing' ? logicalKey(e.code, settings.bindings) : e.code;
    if (!code) return;
    photoKeys.delete(code);
    if (placement.active) return;

    if (code === 'KeyQ') {
      if (activeAbility === 'matter' && gameMode === 'playing') matter.releaseArea();
      else if (gameMode === 'playing' && activeAbility === 'dismantle') casting.onKeyUpQ(performance.now());
      else if (activeAbility === 'teleport') {
        const altDown = e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight');
        teleport.onKeyUpQ(performance.now(), altDown, gameMode === 'playing');
      } else if (activeAbility === 'swap') {
        swap.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'telekinesis') {
        telekinesis.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'fire') {
        fire.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'air') {
        air.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'earth') {
        earth.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'water') {
        water.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'lightning') {
        lightning.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'explosion') {
        explosion.onKeyUpQ(performance.now(), gameMode === 'playing');
      } else if (activeAbility === 'clones') {
        if (cloneQHoldTimer !== null) {
          window.clearTimeout(cloneQHoldTimer);
          cloneQHoldTimer = null;
          if (gameMode === 'playing' && performance.now() - cloneQDownAt < 240) {
            const hpFrac = clones.activeBodyHp / Math.max(1, clones.activeBodyMaxHp);
            const count = settings.clones.defaultSummonCount;
            const spawned = manifest(count, () => clones.manifest(player.getCenterPos(), player.yaw, hpFrac, player.scale,
              settings.character, count, count > 1 ? 'arc' : 'line'));
            if (spawned > 0 && settings.clones.transitionEffects) {
              for (const c of clones.clones.values()) {
                if (c.pos.distanceTo(player.getCenterPos()) < 10) cloneEffects.spawnManifestSmoke(c.pos, c.scale);
              }
              audio.playInterfaceCue(true);
            }
          }
        }
      }
      return;
    }
    if (code === 'KeyX' && activeAbility === 'swap') {
      swap.onKeyUpX();
      return;
    }
    if (code === 'KeyX' && activeAbility === 'water') {
      water.onKeyUpX(gameMode === 'playing');
      return;
    }
    if (code === 'KeyZ' && activeAbility === 'swap') {
      swap.onKeyUpZ();
      return;
    }
    player.setKey(code, false);
  });

  window.addEventListener('mousemove', (e: MouseEvent) => {
    if (photo && e.buttons === 1 && e.target === renderer.domElement) {
      photoAngles.y -= e.movementX * .003;
      photoAngles.x = THREE.MathUtils.clamp(photoAngles.x - e.movementY * .003, -1.55, 1.55);
      camera.quaternion.setFromEuler(photoAngles);
      return;
    }
    if (gameMode !== 'playing' || hud.cloneNetworkOpen) return;
    const locked = document.pointerLockElement === renderer.domElement;
    const looking = locked || (dragLook && (e.buttons & 4) !== 0);
    if (placement.active && looking) { player.onMouseMove(e.movementX, e.movementY); return; }
    if (activeAbility === 'dismantle' && casting.state === 'FOCUS') {
      if (locked) {
        casting.onMouseMove(e.movementX, e.movementY);
      } else {
        casting.setCursorPos(e.clientX, e.clientY);
      }
      return;
    }
    if (!looking || (activeAbility === 'time' && time.rewinding)) return;
    if (
      (activeAbility === 'super-speed' || activeAbility === 'swap' || activeAbility === 'time' || activeAbility === 'matter' || activeAbility === 'limitless') &&
      physicalCarry.isHolding() &&
      (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))
    ) {
      physicalCarry.rotateManual(-e.movementX * 0.008, -e.movementY * 0.008);
      return;
    }
    if (
      activeAbility === 'telekinesis' &&
      telekinesis.isHolding() &&
      (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))
    ) {
      telekinesis.rotateHeld(-e.movementX * 0.008, -e.movementY * 0.008);
      return;
    }
    if (
      activeAbility === 'portals' &&
      portals.isPreviewing() &&
      (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))
    ) {
      portals.rotatePreview(e.movementX);
      return;
    }
    player.onMouseMove(e.movementX, e.movementY);
  });

  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (photo) {
        camera.fov = THREE.MathUtils.clamp(camera.fov + Math.sign(e.deltaY) * 3, 26, 88);
        camera.updateProjectionMatrix();
        return;
      }
      if (gameMode !== 'playing') return;
      if (activeAbility === 'time' && time.rewinding) {
        time.scrub(Math.sign(e.deltaY));
        return;
      }
      if (activeAbility === 'limitless' && !physicalCarry.isHolding()) {
        const direction = Math.sign(-e.deltaY);
        if (direction && (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))) {
          limitless.adjustOutput(direction);
          return;
        }
      }
      if (activeAbility === 'earth' && !physicalCarry.isHolding() && e.altKey &&
        earth.adjustConstructionHeight(Math.sign(-e.deltaY))) return;
      if (e.altKey && e.deltaY && !physicalCarry.isHolding()) {
        const direction = Math.sign(-e.deltaY);
        if (activeAbility === 'dismantle') { casting.cycleSlashForm(direction); return; }
        if (activeAbility === 'matter') { matter.cycleTechnique(direction); return; }
        if (activeAbility === 'fire') { fire.cycleForm(direction); return; }
        if (activeAbility === 'water') { water.cycleForm(direction); return; }
      }
      if (
        activeAbility === 'teleport' &&
        settings.teleport.airBlinkEnabled &&
        (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))
      ) {
        teleport.adjustAirDistance(e.deltaY < 0 ? 1 : -1);
        return;
      }
      if (activeAbility === 'telekinesis' && telekinesis.isHolding()) {
        telekinesis.adjustFocusDistance(e.deltaY < 0 ? 1 : -1);
        return;
      }
      if (activeAbility === 'portals' && portals.isPreviewing()) {
        if (e.shiftKey || player.hasKey('ShiftLeft') || player.hasKey('ShiftRight')) {
          portals.adjustApertureSize(e.deltaY < 0 ? 1 : -1);
        } else {
          portals.adjustFreeDistance(e.deltaY < 0 ? 1 : -1);
        }
        return;
      }
      if (activeAbility === 'size' && !physicalCarry.isHolding() && (e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'))) {
        size.stepScale(e.deltaY < 0 ? 1 : -1);
        return;
      }
      const dist = player.onWheelZoom(e.deltaY);
      hud.setCameraDistanceDisplay(dist);
    },
    { passive: true }
  );

  window.addEventListener('mousedown', (e: MouseEvent) => {
    if (gameMode !== 'playing' || hud.cloneNetworkOpen) return;
    const locked = document.pointerLockElement === renderer.domElement;
    if (dragLook && e.button === 1) {
      e.preventDefault();
      return;
    }
    if (session.defeatedAt !== null) return;
    if (placement.active) {
      if ((locked || dragLook) && e.button === 0) {
        placement.update(camera, player.getEyePosition(), player.getCollider());
        if (placement.confirm()) hud.setPlacement();
      } else if (e.button === 2) {
        placement.cancel();
        hud.setPlacement();
      }
      return;
    }
    if (activeAbility === 'dismantle' && casting.state === 'FOCUS') {
      if (!locked) {
        casting.setCursorPos(e.clientX, e.clientY);
      }
      casting.onMouseDown(e.button);
      return;
    }
    if (activeAbility === 'teleport' && e.button === 2 && teleport.isAiming()) {
      teleport.cancelAim(true);
      return;
    }
    if (activeAbility === 'swap' && e.button === 2 && swap.isTargetingOrLocked()) {
      swap.cancelActiveTargeting();
      return;
    }
    if (!locked && !dragLook) {
      requestLockAndPlay();
      return;
    }
    if ((activeAbility === 'dismantle' || activeAbility === 'flight') && physicalCarry.isHolding()) {
      if (e.button === 0) physicalCarry.startThrowCharge();
      else if (e.button === 2) physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
      return;
    }
    if (activeAbility === 'dismantle') {
      casting.onMouseDown(e.button);
    } else if (activeAbility === 'teleport') {
      if (e.button === 2 && teleport.isAiming()) {
        teleport.cancelAim(true);
        return;
      }
      if (e.button === 0 && !teleport.isAiming() && physicalCarry.isHolding()) {
        physicalCarry.startThrowCharge();
      } else if (e.button === 2 && physicalCarry.isHolding()) {
        physicalCarry.tryDrop(
          player.getHorizVel(),
          false,
          false,
          player.getCollider(),
          player.getBody()
        );
      }
    } else if (activeAbility === 'swap') {
      if (e.button === 2 && swap.isTargetingOrLocked()) {
        swap.cancelActiveTargeting();
        return;
      }
      if (e.button === 0 && !swap.isSelfAiming() && physicalCarry.isHolding()) {
        physicalCarry.startThrowCharge();
      } else if (e.button === 2 && physicalCarry.isHolding()) {
        physicalCarry.tryDrop(
          player.getHorizVel(),
          false,
          false,
          player.getCollider(),
          player.getBody()
        );
      }
    } else if (activeAbility === 'intangibility') {
      if (e.button === 0) phase.request('charge');
      else if (e.button === 2) phase.request('drop');
    } else if (activeAbility === 'telekinesis') {
      if (physicalCarry.isHolding() && !telekinesis.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        telekinesis.onMouseDown(e.button, physicalCarry.isHolding(), e.altKey);
      }
    } else if (activeAbility === 'fire') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        fire.onMouseDown(e.button, false, e.altKey);
      }
    } else if (activeAbility === 'air') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        air.onMouseDown(e.button, false);
      }
    } else if (activeAbility === 'earth') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        earth.onMouseDown(e.button, false);
      }
    } else if (activeAbility === 'water') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        water.onMouseDown(e.button, e.altKey);
      }
    } else if (activeAbility === 'portals') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        portals.onMouseDown(e.button);
      }
    } else if (activeAbility === 'size') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        size.onMouseDown(e.button);
      }
    } else if (activeAbility === 'lightning') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        lightning.onMouseDown(e.button);
      }
    } else if (activeAbility === 'explosion') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) {
          physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
        }
      } else {
        explosion.onMouseDown(e.button);
      }
    } else if (activeAbility === 'clones') {
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
      } else {
        const camOrigin = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camOrigin, camDir);
        if (e.button === 0) {
          const hit = physics.world.castRay(
            new RAPIER.Ray(camOrigin, camDir),
            35,
            true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            player.getCollider(),
            player.getBody()
          );
          if (hit) {
            const pt = camOrigin.clone().addScaledVector(camDir, hit.timeOfImpact);
            const hpFrac = clones.activeBodyHp / Math.max(1, clones.activeBodyMaxHp);
            const spawned = authorizePlayer('clones', 1, () => {
              const clone = clones.manifestAt(pt, player.yaw, hpFrac, player.scale, settings.character);
              if (!clone) return false;
              if (settings.clones.transitionEffects) cloneEffects.spawnManifestSmoke(clone.pos, clone.scale);
              return true;
            });
            if (spawned && settings.clones.transitionEffects) {
              audio.playInterfaceCue(true);
            }
          } else {
            clones.showFeedback('Aim at a surface within 35m to manifest', 800);
          }
        } else if (e.button === 2) {
          const aimed = actors.raycast(camOrigin, camDir, 60);
          if (aimed?.kind === 'body') {
            clones.selectClone(aimed.id);
          } else {
            const sel = clones.getSelectedOrFirstLivingId();
            if (sel !== null) {
              const target = clones.clones.get(sel);
              if (target?.status === 'dormant') clones.awakenClone(sel);
              else clones.sleepClone(sel);
            }
          }
        }
      }
    } else if (activeAbility === 'time' || activeAbility === 'matter' || activeAbility === 'limitless') {
      if (time.rewinding) return;
      if (physicalCarry.isHolding()) {
        if (e.button === 0) physicalCarry.startThrowCharge();
        else if (e.button === 2) physicalCarry.tryDrop(player.getHorizVel(), false, false, player.getCollider(), player.getBody());
      } else if (activeAbility === 'time') {
        if (e.button === 0) {
          if (time.frozenCount || authorizePlayer('time', .65, () => true)) time.toggleFreeze();
        }
        else if (e.button === 2) {
          time.beginPreview();
          if (time.rewinding) audio.setAmbienceActive(false);
        }
      } else if (activeAbility === 'limitless') {
        if (e.button === 0) limitless.press(e.altKey || player.hasKey('AltLeft') || player.hasKey('AltRight'));
        else if (e.button === 2) limitless.cancel();
      } else if (e.button === 0) matter.pressPrimary();
      else if (e.button === 2) matter.abort();
    } else if (activeAbility === 'super-speed') {
      if (e.button === 0 && physicalCarry.isHolding()) {
        physicalCarry.startThrowCharge();
      } else if (e.button === 2 && physicalCarry.isHolding()) {
        physicalCarry.tryDrop(
          player.getHorizVel(),
          player.superSpeed.perception.isSlowed(),
          false,
          player.getCollider(),
          player.getBody()
        );
      }
    }
  });

  window.addEventListener('mouseup', (e: MouseEvent) => {
    if (placement.active) return;
    if (gameMode !== 'playing' || hud.cloneNetworkOpen) return;
    if ((activeAbility === 'dismantle' || activeAbility === 'flight') && e.button === 0 &&
      physicalCarry.phase === 'charging_throw') {
      player.getCameraOriginAndDir(interactionOrigin, interactionDirection);
      physicalCarry.releaseThrow(interactionOrigin, interactionDirection, player.getVelocity(), player.getCollider(), player.getBody());
      return;
    }
    if (activeAbility === 'dismantle') {
      casting.onMouseUp(e.button);
    } else if (activeAbility === 'telekinesis') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        telekinesis.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'fire') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        fire.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'air') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        air.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'earth') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        earth.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'water') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        water.onMouseUp(e.button);
      }
    } else if (activeAbility === 'portals') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        portals.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'size') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        size.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'lightning') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        lightning.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'explosion') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const camPos = new THREE.Vector3();
        const camDir = new THREE.Vector3();
        player.getCameraOriginAndDir(camPos, camDir);
        physicalCarry.releaseThrow(camPos, camDir, player.getVelocity(), player.getCollider(), player.getBody());
      } else {
        explosion.onMouseUp(e.button, gameMode === 'playing');
      }
    } else if (activeAbility === 'time' || activeAbility === 'matter' || activeAbility === 'limitless') {
      if (e.button === 0 && physicalCarry.phase === 'charging_throw') {
        const origin = new THREE.Vector3();
        const direction = new THREE.Vector3();
        player.getCameraOriginAndDir(origin, direction);
        physicalCarry.releaseThrow(origin, direction, player.getVelocity(), player.getCollider(), player.getBody());
      } else if (activeAbility === 'time' && e.button === 2 && time.rewinding) {
        if (time.commitPreview()) {
          effects.clearAll();
          fireEffects?.clear();
          waterEffects.clear();
        }
        audio.setAmbienceActive(!time.stopped);
      } else if (activeAbility === 'matter' && e.button === 0) matter.releasePrimary();
      else if (activeAbility === 'limitless' && e.button === 0) limitless.release();
    } else if (activeAbility === 'intangibility' && e.button === 0) {
      phase.request('throw');
    } else if (
      (activeAbility === 'super-speed' || activeAbility === 'teleport' || activeAbility === 'swap') &&
      e.button === 0 &&
      physicalCarry.phase === 'charging_throw'
    ) {
      const camPos = new THREE.Vector3();
      const camDir = new THREE.Vector3();
      player.getCameraOriginAndDir(camPos, camDir);
      physicalCarry.releaseThrow(
        camPos,
        camDir,
        player.getVelocity(),
        player.getCollider(),
        player.getBody()
      );
    }
  });

  window.addEventListener('contextmenu', (e: MouseEvent) => {
    if (gameMode === 'playing') {
      e.preventDefault();
    }
  });

  let prevMs = performance.now();
  const startMs = prevMs;

  const carryBlockNormal = new THREE.Vector3();
  const speedCamOrigin = new THREE.Vector3();
  const speedCamDir = new THREE.Vector3();

  const frame = (nowMs: number): void => {
    requestAnimationFrame(frame);

    const realDt = Math.min(
      CONFIG.physics.maxRealDt,
      Math.max(0, (nowMs - prevMs) / 1000)
    );
    prevMs = nowMs;
    const elapsedSec = (nowMs - startMs) / 1000;
    const worldStart = physics.simulatedSeconds;
    let environmentDt = 0;
    const menuScreen = hud.menuScreen;
    player.defeatedPose = session.defeatedAt !== null;
    if (menuScreen === 'foundation' && lastMenuScreen !== menuScreen) {
      foundationUi.syncRules();
      refreshDirector();
    }

    if (menuScreen === 'character') {
      lastMenuScreen = menuScreen;
      characterStage.render(renderer, realDt, motionIsReduced());
      return;
    }

    if (photo) {
      camera.getWorldDirection(cameraBearing);
      const forward = Number(photoKeys.has('KeyW')) - Number(photoKeys.has('KeyS'));
      const strafe = Number(photoKeys.has('KeyD')) - Number(photoKeys.has('KeyA'));
      const vertical = Number(photoKeys.has('Space')) - Number(photoKeys.has('ControlLeft') || photoKeys.has('ControlRight'));
      const step = realDt * (photoKeys.has('ShiftLeft') ? 30 : 10);
      camera.position.addScaledVector(cameraBearing, forward * step);
      camera.position.x -= cameraBearing.z * strafe * step;
      camera.position.z += cameraBearing.x * strafe * step;
      camera.position.y = THREE.MathUtils.clamp(camera.position.y + vertical * step, -2, 120);
      camera.position.x = THREE.MathUtils.clamp(camera.position.x, -WORLD_BOUNDS.innerEdge, WORLD_BOUNDS.innerEdge);
      camera.position.z = THREE.MathUtils.clamp(camera.position.z, -WORLD_BOUNDS.innerEdge, WORLD_BOUNDS.innerEdge);
      arena.update(0, camera.position, camera.position, true, false);
    } else if (gameMode === 'playing' && placement.active) {
      player.syncCamera(0, 0, 1, realDt);
      hud.setPlacement(placement.update(camera, player.getEyePosition(), player.getCollider()));
      effects.setViewmodelVisible(false);
    } else if (gameMode === 'playing') {
      const flyingMode = activeAbility === 'flight';
      const speedMode = activeAbility === 'super-speed';
      const teleportMode = activeAbility === 'teleport';
      const swapMode = activeAbility === 'swap';
      if (flyingMode) flightEffects ??= new FlightEffects(scene);
      const speedVisuals = speedMode ? (speedEffects ??= new SuperSpeedEffects(scene)) : undefined;
      const dismantleMode = activeAbility === 'dismantle';
      const reducedMotion = motionIsReduced();
      if (time.stopped && realDt > 0 && session.rules.resources &&
        !authorizePlayer('time', 1, () => true, realDt)) {
        time.toggleStop();
        audio.setAmbienceActive(true);
      }

      if (dismantleMode) {
        casting.update(nowMs, realDt);
      }

      if (speedMode) {
        const speedRes = physics.stepRealTime(
          realDt,
          (tickRealDt) => {
            if (physicalCarry.isHolding()) {
              const rotKey = (player.hasKey('KeyZ') ? 1 : 0) - (player.hasKey('KeyX') ? 1 : 0);
              if (rotKey !== 0) {
                physicalCarry.rotateManual(rotKey * 2.4 * tickRealDt, 0);
              }
            }
            const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(
              physicalCarry.getHeldWeightClass(),
              hasBlock ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle
            );
            const worldScale = player.stepSuperSpeedMode(
              tickRealDt,
              physicalCarry.getHeldEntity()?.body.handle,
              hasBlock ? carryBlockNormal : null
            );
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(
              tickRealDt,
              player.getCenterPos(),
              player.getFeetPosition().y,
              player.getCollider(),
              player.getBody(),
              player.yaw,
              player.pitch,
              player.viewMode,
              speedCamOrigin,
              speedCamDir,
              player.orbitDist,
              settings.superSpeed.extendedReach,
              player.getHorizVel().length(),
              player.superSpeed.perception.isSlowed()
            );
            return worldScale;
          },
          true
        );

        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of speedRes.cues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) {
            effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
          }
        }
        for (const ev of player.superSpeed.events) {
          if (ev.kind === 'perception_enter' || ev.kind === 'perception_exit') {
            audio.playPerceptionShift(ev.kind === 'perception_enter');
          } else if (ev.kind === 'footstep') {
            audio.playSpeedFootstep(ev.surface ?? 'grass', ev.strength, false);
            effects.spawnSpeedFootDust(ev.position, ev.direction, ev.strength * 0.72, ev.surface ?? 'grass');
          } else if (ev.kind === 'wall_step') {
            audio.playSpeedFootstep(ev.surface ?? 'concrete', ev.strength, true);
            effects.spawnSpeedFootDust(ev.position, ev.direction, ev.strength * 0.6, 'concrete');
          } else if (ev.kind === 'water_splash') {
            audio.playSpeedFootstep('water', ev.strength, false);
            arena.splash(ev.position,ev.strength);
            effects.spawnSpeedFootDust(ev.position, ev.direction, ev.strength * 0.9, 'water');
            if (!reducedMotion && settings.superSpeed.vfxStyle !== 'minimal') {
              speedVisuals?.spawnWaterRipple(ev.position, ev.strength);
            }
          } else if (ev.kind === 'brake') {
            audio.playSpeedBrake(ev.strength);
            effects.spawnSpeedFootDust(ev.position, ev.direction, ev.strength * 1.15, ev.surface ?? 'grass');
          } else if (ev.kind === 'land') {
            audio.playSpeedFootstep(ev.surface ?? 'grass', ev.strength, false);
            effects.spawnLandingDust(ev.position, ev.strength * 0.65, ev.surface === 'wood' || ev.surface === 'metal' ? ev.surface : 'concrete');
          } else if (ev.kind === 'threshold') {
            if (!reducedMotion && settings.superSpeed.vfxStyle !== 'minimal') {
              speedVisuals?.spawnAirPulse(ev.position, ev.direction, ev.strength);
            }
          }
        }
        player.superSpeed.events.length = 0;

        for (const cEv of physicalCarry.events) {
          audio.playCarryAction(cEv);
        }
        physicalCarry.events.length = 0;

        const ss = player.superSpeed;
        const speedFlow = THREE.MathUtils.clamp((ss.horizSpeed - 6) / Math.max(20, ss.settings.maxSprintSpeed - 6), 0, 1);
        const sideways = ss.acceleration.x * Math.cos(player.yaw) - ss.acceleration.z * Math.sin(player.yaw);
        audio.setFlightWind(speedFlow * 0.72, sideways * 0.003);
        audio.setPerceptionLevel(ss.perception.blend);

        const speedFov = reducedMotion
          ? 0
          : THREE.MathUtils.smoothstep(ss.horizSpeed, 8, ss.settings.maxSprintSpeed) *
            CONFIG.superSpeed.maxFovKick *
            settings.superSpeed.effectIntensity;
        const percPulse = reducedMotion ? 0 : Math.max(0, 1 - ss.perception.pulseAge);
        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;

        effects.setViewmodelVisible(false);
        const { shakePitch, shakeYaw } = effects.update(
          realDt,
          camera,
          false,
          speedFov,
          ss.perception.blend,
          percPulse,
          worldDt
        );
        const alpha = physics.getRealInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        speedVisuals?.update(
          realDt,
          worldDt,
          ss,
          player.character,
          camera,
          player.viewMode === 'first',
          settings.superSpeed.vfxStyle,
          settings.superSpeed.effectIntensity,
          reducedMotion
        );

        hud.updateSpeed(
          nowMs,
          realDt,
          ss,
          physicalCarry.getHudSnapshot(),
          physics,
          casting.feedback,
          speedRes.worldDtLast
        );
      } else if (teleportMode) {
        const altDown = player.hasKey('AltLeft') || player.hasKey('AltRight');
        teleport.update(nowMs, realDt, altDown, reducedMotion);

        const teleportCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('KeyZ') ? 1 : 0) - (player.hasKey('KeyX') ? 1 : 0);
            if (rotKey !== 0) {
              physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
        });

        for (const cEv of physicalCarry.events) {
          audio.playCarryAction(cEv);
        }
        physicalCarry.events.length = 0;

        for (const cue of teleportCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) {
            effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
          }
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(
          player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding()
        );
        const { shakePitch, shakeYaw } = effects.update(
          realDt,
          camera,
          false,
          0,
          0,
          0,
          worldDt
        );
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);

        hud.updateTeleport(
          nowMs,
          realDt,
          teleport.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          teleport.feedback ?? casting.feedback
        );
      } else if (swapMode) {
        const swapCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) {
              physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
        }, true);

        for (const cEv of physicalCarry.events) {
          audio.playCarryAction(cEv);
        }
        physicalCarry.events.length = 0;

        for (const impact of physics.takeImpactCues()) presentImpact(impact);

        for (const cue of swapCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) {
            effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
          }
        }

        swap.update(nowMs, realDt, reducedMotion);

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(
          player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding()
        );
        const { shakePitch, shakeYaw } = effects.update(
          realDt,
          camera,
          false,
          0,
          0,
          0,
          worldDt
        );
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);

        hud.updateSwap(
          nowMs,
          realDt,
          swap.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          swap.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'telekinesis') {
        const tkCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          } else if (telekinesis.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) telekinesis.rotateHeld(rotKey * 2.2 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
          telekinesis.stepFixed(fixedDt);
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of tkCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        telekinesis.update(nowMs, realDt, reducedMotion);
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        hud.updateTelekinesis(
          nowMs,
          realDt,
          telekinesis.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          telekinesis.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'fire') {
        const fireCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
          fire.stepFixed(fixedDt, fixedDt);
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of fireCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        fire.update(realDt, settings.reducedFlashes || reducedMotion);
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        hud.updateFire(
          nowMs,
          realDt,
          fire.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          fire.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'air') {
        const airCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
          air.stepFixed(fixedDt, fixedDt);
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of airCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        air.update(realDt, reducedMotion);
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        hud.updateAir(
          nowMs,
          realDt,
          air.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          air.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'earth') {
        const earthCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
          earth.stepFixed(fixedDt);
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of earthCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        earth.update(realDt);
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        hud.updateEarth(
          nowMs,
          realDt,
          earth.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          earth.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'water') {
        const waterCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of waterCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        water.step(worldDt, realDt);
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        const waterSnap = water.getSnapshot();
        hud.updateWater(
          nowMs,
          realDt,
          waterSnap,
          physicalCarry.getHudSnapshot(),
          physics,
          waterSnap.feedback && waterSnap.feedbackTone === 'warn' ? { message: waterSnap.feedback, untilMs: nowMs + 100 } : casting.feedback
        );
      } else if (activeAbility === 'portals') {
        const portalCues = physics.step(
          realDt,
          (fixedDt) => {
            if (physicalCarry.isHolding()) {
              const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
              if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
            const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(
              physicalCarry.getHeldWeightClass(),
              hasBlock ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle
            );
            player.stepNormalTick(fixedDt);
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(
              fixedDt,
              player.getCenterPos(),
              player.getFeetPosition().y,
              player.getCollider(),
              player.getBody(),
              player.yaw,
              player.pitch,
              player.viewMode,
              speedCamOrigin,
              speedCamDir,
              player.orbitDist,
              false,
              player.getHorizVel().length(),
              false
            );
          },
          true
        );

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of portalCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        portals.update(realDt, reducedMotion);
        hud.updatePortals(
          nowMs,
          realDt,
          portals.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          portals.getFeedback() ?? casting.feedback
        );
      } else if (activeAbility === 'size') {
        const sizeCues = physics.step(
          realDt,
          (fixedDt) => {
            if (physicalCarry.isHolding()) {
              const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
              if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
            const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(
              physicalCarry.getHeldWeightClass(),
              hasBlock ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle
            );
            player.stepNormalTick(fixedDt);
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(
              fixedDt,
              player.getCenterPos(),
              player.getFeetPosition().y,
              player.getCollider(),
              player.getBody(),
              player.yaw,
              player.pitch,
              player.viewMode,
              speedCamOrigin,
              speedCamDir,
              player.orbitDist,
              false,
              player.getHorizVel().length(),
              false
            );
          },
          true
        );

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of sizeCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        size.update(realDt, gameMode === 'playing', reducedMotion);
        hud.updateSize(
          nowMs,
          realDt,
          size.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          size.getFeedback() ?? casting.feedback
        );
      } else if (activeAbility === 'lightning') {
        const lightningCues = physics.step(
          realDt,
          (fixedDt) => {
            if (physicalCarry.isHolding()) {
              const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
              if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
            const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(
              physicalCarry.getHeldWeightClass(),
              hasBlock ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle
            );
            player.stepNormalTick(fixedDt);
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(
              fixedDt,
              player.getCenterPos(),
              player.getFeetPosition().y,
              player.getCollider(),
              player.getBody(),
              player.yaw,
              player.pitch,
              player.viewMode,
              speedCamOrigin,
              speedCamDir,
              player.orbitDist,
              false,
              player.getHorizVel().length(),
              false
            );
          },
          true
        );

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of lightningCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        lightning.update(realDt, worldDt);
        hud.updateLightning(
          nowMs,
          realDt,
          lightning.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          lightning.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'explosion') {
        const expCues = physics.step(
          realDt,
          (fixedDt) => {
            if (physicalCarry.isHolding()) {
              const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
              if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
            }
            const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(
              physicalCarry.getHeldWeightClass(),
              hasBlock ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle
            );
            player.stepNormalTick(fixedDt);
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(
              fixedDt,
              player.getCenterPos(),
              player.getFeetPosition().y,
              player.getCollider(),
              player.getBody(),
              player.yaw,
              player.pitch,
              player.viewMode,
              speedCamOrigin,
              speedCamDir,
              player.orbitDist,
              false,
              player.getHorizVel().length(),
              false
            );
          },
          true
        );

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of expCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        explosion.update(realDt, worldDt);
        hud.updateExplosion(
          nowMs,
          realDt,
          explosion.getHudSnapshot(),
          physicalCarry.getHudSnapshot(),
          physics,
          explosion.feedback ?? casting.feedback
        );
      } else if (activeAbility === 'time' || activeAbility === 'matter' || activeAbility === 'limitless') {
        const temporal = activeAbility === 'time';
        const spatial = activeAbility === 'limitless';
        const suspended = temporal && (time.stopped || time.rewinding);
        let advancedDt = 0;
        if (!time.rewinding) {
          const result = physics.stepRealTime(realDt, (fixedDt) => {
            if (spatial) limitless.step(fixedDt);
            else if (!temporal) matter.step(fixedDt);
            if (physicalCarry.isHolding()) {
              const rotation = Number(player.hasKey('BracketLeft')) - Number(player.hasKey('BracketRight'));
              if (rotation) physicalCarry.rotateManual(rotation * 2.4 * fixedDt, 0);
            }
            const blocked = physicalCarry.getCarryBlockNormal(carryBlockNormal);
            player.setCarryState(physicalCarry.getHeldWeightClass(), blocked ? carryBlockNormal : null,
              physicalCarry.getHeldEntity()?.body.handle);
            if (suspended) player.stepStoppedTime(fixedDt);
            else player.stepNormalTick(fixedDt, spatial && limitless.infinity ? limitless.limitTravel : undefined);
            if (suspended) physics.refreshSceneQueries();
            player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
            physicalCarry.step(fixedDt, player.getCenterPos(), player.getFeetPosition().y,
              player.getCollider(), player.getBody(), player.yaw, player.pitch, player.viewMode,
              speedCamOrigin, speedCamDir, player.orbitDist, false, player.getHorizVel().length());
            if (spatial) limitless.resistApproach(fixedDt);
            return suspended ? 0 : 1;
          }, true, (dt) => { advancedDt += dt; });
          for (const cue of result.cues) {
            audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
            if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
          }
          for (const impact of physics.takeImpactCues()) presentImpact(impact);
          for (const event of physicalCarry.events) audio.playCarryAction(event);
          physicalCarry.events.length = 0;
        }
        environmentDt = advancedDt;
        const alpha = time.rewinding ? 1 : physics.getRealInterpolationAlpha();
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding());
        restorationCastAge += realDt;
        if (spatial) {
          limitless.update(realDt);
          const aiming = limitless.aiming;
          effects.setSpatialHandPose(!!aiming, limitless.castAge, aiming?.technique ?? limitless.castAction);
          player.setElementalPose(aiming || limitless.castAge < 0.29 ? {
            ability: 'limitless', action: aiming ? 'aim' : limitless.castAction === 'blue' ? 'field' : 'shot',
            age: aiming ? 1 : limitless.castAge, holdBlend: aiming ? 0.42 + limitless.charge() * 0.28 : 0,
            twoHanded: (aiming?.technique ?? limitless.castAction) === 'purple',
          } : undefined);
        } else {
          const posing = temporal ? time.rewinding : matter.activeCast;
          player.setElementalPose(posing || restorationCastAge < 0.3 ? {
            ability: temporal ? 'time' : 'matter',
            action: posing ? temporal ? 'rewind' : 'repair' : restorationCast,
            age: restorationCastAge,
            holdBlend: posing ? 0.62 : 0,
          } : undefined);
        }
        const shake = effects.update(realDt, camera, false, 0, 0, 0, advancedDt,
          temporal ? { stopped: time.stopped, rewinding: time.rewinding } : undefined);
        player.update(realDt, spatial ? shake.shakePitch : 0, spatial ? shake.shakeYaw : 0, alpha);
        physicalCarry.syncVisuals(alpha);
        if (temporal) {
          time.update(realDt);
          hud.updateTime(nowMs, realDt, time, physicalCarry.getHudSnapshot(), physics, casting.feedback);
        } else if (spatial) {
          if (!limitlessEffects) {
            limitlessEffects = new LimitlessEffects(scene);
            limitlessEffects.onDistortionImpulse = (pos, dir, strength) => {
              effects.spawnImpactDistortion(pos, dir, strength, 240);
            };
          }
          limitlessEffects.update(realDt, limitless, player, settings.limitless.effectIntensity,
            settings.quality === 'low', reducedMotion || settings.reducedFlashes, settings.limitless.infinityOutline);
          const field = limitless.field;
          const charge = limitless.charge();
          const pan = field ? spatialPan.copy(field.center).project(camera).x * 0.63 : 0;
          audio.setSpatialLoop(limitless.aiming ? 0.34 + charge * 0.45 :
            field ? 0.7 / (1 + camera.position.distanceTo(field.center) * 0.09) : 0,
            limitless.aiming ? charge : 0.28, limitless.aiming?.technique === 'purple', pan);
          hud.updateLimitless(nowMs, realDt, limitless, physicalCarry.getHudSnapshot(), physics, casting.feedback);
        } else {
          matter.update(realDt);
          hud.updateMatter(nowMs, realDt, matter, physicalCarry.getHudSnapshot(), physics, casting.feedback);
        }
      } else if (activeAbility === 'intangibility') {
        const quietMotion = reducedMotion || settings.phase.reducedMotion;
        player.spectralReducedMotion = quietMotion;
        const cues = physics.step(realDt, (dt) => phase.step(dt, settings.phase), true);

        for (const event of physicalCarry.events) audio.playCarryAction(event);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of cues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        {
          const alpha = physics.getInterpolationAlpha();
          const held = physicalCarry.getHeldEntity();
          effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !held);
          const { shakePitch, shakeYaw } = effects.update(realDt, camera, false);
          player.update(realDt, shakePitch, shakeYaw, alpha);
          physicalCarry.syncVisuals(alpha);
          for (const transition of phase.transitions) {
            spectralEffects.pulse(transition.state, transition.position, quietMotion);
            const cue = transition.state === 'solid' ? 'out' : transition.state === 'embedded' ? 'embedded' : 'in';
            audio.playSpectralCue(cue, settings.phase.audio);
          }
          phase.transitions.length = 0;
          const crossed = spectralEffects.update(realDt, player, held?.mesh, held?.body, settings.phase, quietMotion);
          if (crossed) audio.playSpectralCue('cross', settings.phase.audio);
          const state = player.phaseState;
          const moving = (state === 'selective' || state === 'full') && !phase.ejecting;
          const flow = moving ? 0.13 + Math.min(0.22, player.getVelocity().length() / 80) : 0;
          audio.setFlightWind(flow * settings.phase.audio);

          environmentDt = realDt;
          hud.updateSpectral(state, phase.preference, spectralEffects.depth, spectralEffects.subsurfaceView,
            spectralEffects.heading, player.phaseBoundary, phase.feedback, phase.ejecting, physicalCarry.getHudSnapshot(),
            state === 'solid' || settings.phase.carry, player.isGrounded(), realDt, physics);
        }
      } else if (activeAbility === 'clones') {
        const cloneCues = physics.step(realDt, (fixedDt) => {
          if (physicalCarry.isHolding()) {
            const rotKey = (player.hasKey('BracketLeft') ? 1 : 0) - (player.hasKey('BracketRight') ? 1 : 0);
            if (rotKey !== 0) physicalCarry.rotateManual(rotKey * 2.4 * fixedDt, 0);
          }
          const hasBlock = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(
            physicalCarry.getHeldWeightClass(),
            hasBlock ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle
          );
          player.stepNormalTick(fixedDt);
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          physicalCarry.step(
            fixedDt,
            player.getCenterPos(),
            player.getFeetPosition().y,
            player.getCollider(),
            player.getBody(),
            player.yaw,
            player.pitch,
            player.viewMode,
            speedCamOrigin,
            speedCamDir,
            player.orbitDist,
            false,
            player.getHorizVel().length(),
            false
          );
        }, true);

        for (const cEv of physicalCarry.events) audio.playCarryAction(cEv);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of cloneCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
        }

        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        effects.setViewmodelVisible(player.isShowingFirstPersonViewmodel() && !physicalCarry.isHolding() && !clones.isObserving);
        const { shakePitch, shakeYaw } = effects.update(realDt, camera, false, 0, 0, 0, worldDt);
        const alpha = physics.getInterpolationAlpha();
        player.update(realDt, shakePitch, shakeYaw, alpha);
        physicalCarry.syncVisuals(alpha);
        hud.updateClones(
          nowMs,
          realDt,
          clones.getHudSnapshot(player.getCenterPos(), nowMs),
          physicalCarry.getHudSnapshot(),
          physics,
          casting.feedback
        );
      } else {
        const stepCarry = (dt: number) => {
          if (physicalCarry.isHolding()) {
            const rotation = Number(player.hasKey('BracketLeft')) - Number(player.hasKey('BracketRight'));
            if (rotation) physicalCarry.rotateManual(rotation * 2.4 * dt, 0);
          }
          player.getCameraOriginAndDir(speedCamOrigin, speedCamDir);
          const blocked = physicalCarry.getCarryBlockNormal(carryBlockNormal);
          player.setCarryState(physicalCarry.getHeldWeightClass(), blocked ? carryBlockNormal : null,
            physicalCarry.getHeldEntity()?.body.handle);
          physicalCarry.step(dt, player.getCenterPos(), player.getFeetPosition().y, player.getCollider(), player.getBody(),
            player.yaw, player.pitch, player.viewMode, speedCamOrigin, speedCamDir, player.orbitDist, false,
            player.getHorizVel().length(), false);
        };
        const flightCues = flyingMode ? physics.step(realDt, (dt) => {
          player.stepFlightMode(dt);
          stepCarry(dt);
        }) : null;
        if (flyingMode) {
          for (const impact of physics.takeImpactCues()) presentImpact(impact);
          for (const event of player.flight.events) {
            if (event.kind === 'landing' && event.strength >= 0.70) {
              presentImpact({
                source: 'landing', outcome: 'contact', kind: event.surface ?? 'concrete',
                position: event.position, normal: event.direction, direction: event.direction.clone().negate(),
                strength: event.strength, collapsePositions: [],
              });
              if (!settings.reducedEffects) flightEffects?.burst(event);
              continue;
            }
            audio.playFlightPulse(event);
            const groundEvent = event.kind === 'takeoff' || event.kind === 'landing';
            if (!settings.reducedEffects) {
              flightEffects?.burst(event);
              if (groundEvent) effects.spawnLandingDust(event.position, event.strength * 0.68, event.surface ?? 'concrete');
            }
            if (!reducedMotion && event.kind === 'boost') effects.triggerFlightPressure(0);
            if (!reducedMotion && groundEvent && event.strength > 0.57) effects.triggerFlightPressure(event.strength);
          }
          player.flight.events.length = 0;
          const yaw = player.yaw;
          const sideways = player.flight.acceleration.x * Math.cos(yaw) - player.flight.acceleration.z * Math.sin(yaw);
          audio.setFlightWind(player.flight.airflow, sideways * 0.0045);
        }

        const airspeed = player.flight.active ? player.flight.speed : 0;
        const cruise = Math.min(1, airspeed / CONFIG.flight.cruiseSpeed);
        const boost = THREE.MathUtils.clamp((airspeed - CONFIG.flight.cruiseSpeed)
          / (CONFIG.flight.boostSpeed - CONFIG.flight.cruiseSpeed), 0, 1);
        const flightFov = reducedMotion ? 0 :
          THREE.MathUtils.lerp(CONFIG.flight.cruiseFov * cruise, CONFIG.flight.boostFov, boost);
        effects.setViewmodelVisible(dismantleMode && player.isShowingFirstPersonViewmodel());
        const worldDt = realDt * physics.getTimeScale();
        environmentDt = worldDt;
        const { shakePitch, shakeYaw } = effects.update(
          realDt,
          camera,
          dismantleMode && casting.state === 'FOCUS',
          flightFov,
          0,
          0,
          worldDt
        );

        player.update(realDt, shakePitch, shakeYaw, flyingMode ? physics.getInterpolationAlpha() : undefined);
        effects.setFocusOrigin(dismantleMode && casting.state === 'FOCUS' && player.viewMode === 'third'
          ? player.getCastOriginWorld() : undefined);

        const collisionCues = flightCues ?? physics.step(realDt, stepCarry);
        physicalCarry.syncVisuals(physics.getInterpolationAlpha());
        for (const event of physicalCarry.events) audio.playCarryAction(event);
        physicalCarry.events.length = 0;
        for (const impact of physics.takeImpactCues()) presentImpact(impact);
        for (const cue of collisionCues) {
          audio.playCollisionImpact(cue.speed, cue.kind,
            soundProjection.copy(cue.position).project(camera).x * .65, camera.position.distanceTo(cue.position));
          if (cue.speed > 2.3 && cue.volume > 0.08) {
            effects.spawnLandingDust(cue.position, cue.volume, cue.kind);
          }
        }

        if (flyingMode) {
          if (!settings.reducedEffects) {
            flightEffects?.update(realDt, player.flight, player.character.root.position, camera,
              player.viewMode === 'first', settings.quality === 'low');
          } else {
            flightEffects?.clear();
          }
          hud.updateFlight(nowMs, realDt, player.flight, physics, casting.feedback);
        } else {
          hud.update(nowMs, realDt, casting, physics);
        }
        hud.updateCarryHud(physicalCarry.getHudSnapshot(), casting.state === 'FOCUS', '[ ]');
      }
    } else {
      effects.setViewmodelVisible(false);
      if (gameMode === 'start') {
        effects.update(realDt, camera, false);
        const archive = menuScreen === 'archive';
        player.character.root.visible = !archive;
        player.update(realDt, 0, 0);
        const focus = frameValleyMenu(camera, elapsedSec, archive, hud.previewAbility,
          motionIsReduced(), lastMenuScreen !== menuScreen, realDt);
        arena.update(0, focus, camera.position, true, false);
      }
    }

    if (gameMode !== 'start' && !photo) {
      const feet = player.getFeetPosition();
      if (nowMs - lastShelterCheck > 150) {
        const above = physics.world.castRay(new RAPIER.Ray(camera.position, overhead), 15, true,
          undefined, undefined, player.getCollider());
        sheltered = above !== null || spectralEffects.subsurfaceView;
        lastShelterCheck = nowMs;
      }
      const state = arena.environment;
      arena.update(environmentDt, feet, camera.position,
        settings.reducedFlashes || settings.reducedEffects, sheltered);
      if (gameMode === 'playing') {
        advanceSlashes(physics.simulatedSeconds - worldStart);
        if (hud.inspectingPhysics && renderer.info.render.frame % 8 === 0) {
          player.getCameraOriginAndDir(interactionOrigin, interactionDirection);
          const hit = physics.world.castRay(new RAPIER.Ray(interactionOrigin, interactionDirection), 90, true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player.getCollider(), player.getBody());
          const actor = hit && actors.fromCollider(hit.collider);
          hud.showDebugCollider(actor ? `${actor.label} · actor` : hit ? physics.describeInteraction(hit.collider) : '');
        }
        arena.finishDistrictPhysics(player.getCenterPos(), environmentDt);
        // Apply controller ownership changes between simulation steps.
        const activeState = {
          pos: player.getCenterPos(), vel: player.getVelocity(), yaw: player.yaw,
          scale: player.scale, archetype: settings.character, collider: player.getCollider(),
          grounded: player.isGrounded(),
          portalTrack: portals.capturePlayerTransit(),
        };
        if (pendingDefeatBody) {
          if (pendingDefeatBody === clones.activeKey && clones.activeBodyHp === 0) {
            physicalCarry.reset();
            resetBodyActions();
            const successor = clones.onActiveBodyDefeated(activeState);
            blockUntil = dodgeUntil = 0;
            if (successor) applyBodyTransfer(successor, true);
            else session.defeatedAt = session.clock;
          }
          pendingDefeatBody = undefined;
        }
        if (session.defeatedAt !== null && (session.rules.respawn === 'immediate' ||
          (session.rules.respawn === 'delayed' && session.clock - session.defeatedAt >= session.rules.respawnDelay))) {
          respawnPlayer();
        }
        scenarios.update(physics.simulatedSeconds - worldStart, session.defeatedAt !== null);
        if (session.defeatedAt === null && clones.hasPendingTransfer && !time.stopped && !time.rewinding) {
          if (player.phaseState !== 'solid') {
            clones.cancelPendingTransfer('Materialize before inhabiting another body');
          } else if (!physicalCarry.isHolding() || physicalCarry.tryDrop(player.getHorizVel(),
              activeAbility === 'super-speed' && player.superSpeed.perception.isSlowed(), false,
              player.getCollider(), player.getBody())) {
            const transfer = clones.commitPendingTransfer(activeState);
            if (transfer) {
              resetBodyActions();
              applyBodyTransfer(transfer);
            }
          } else {
            clones.cancelPendingTransfer('Clear the carried object before inhabiting another body');
          }
        }

        let exchange: ReturnType<ConsciousnessNetwork['commitPendingExchange']> = null;
        if (session.defeatedAt === null && clones.hasPendingExchange && !time.stopped && !time.rewinding) {
          if (physicalCarry.isHolding() || player.phaseState !== 'solid') {
            clones.cancelPendingExchange('Materialize and put down held objects before exchanging');
          } else {
            exchange = clones.commitPendingExchange(player.getCenterPos(), player.getVelocity(),
              player.scale, player.getColliderHandle(), player.isGrounded());
          }
        }
        if (exchange) {
          player.teleportPose(exchange.newActiveCenter, {
            supported: exchange.grounded,
            surfaceNormal: new THREE.Vector3(0, 1, 0),
            preserveMomentum: false,
            overrideVelocity: exchange.newActiveVel,
          });
          portals.resetPlayerTransit();
          if (settings.clones.transitionEffects) {
            cloneEffects.spawnTransferPulse(exchange.prevActiveCenter, 0xe5b869);
            cloneEffects.spawnTransferPulse(exchange.newActiveCenter, 0xe5b869);
          }
          audio.playInterfaceCue(true);
        }
        if (session.clock >= nextPrune) {
          session.pruneBodies((key) => !!actors.get(key as ActorKey));
          nextPrune = session.clock + 2;
        }

        // Prevent accidental main-body movement while observing another body
        player.setControlsEnabled(session.defeatedAt === null && !clones.isObserving && !hud.cloneNetworkOpen &&
          !casting.movementLocked(nowMs), !hud.cloneNetworkOpen && casting.state !== 'FOCUS');

        const door = placement.active ? undefined : aimAtDoor();
        hud.setWorldInteraction(nowMs < interactUntil ? interactLabel : door ? 'E · Open / close door' : '');
        if (nowMs >= nextThreatSample) {
          nextThreatSample = nowMs + 120;
          let target: ReturnType<ActorRegistry['raycast']>;
          if (session.rules.playerDamage && settings.hudMode !== 'hidden' && !placement.active &&
            !clones.isObserving && !hud.cloneNetworkOpen && session.defeatedAt === null) {
            player.getCameraOriginAndDir(interactionOrigin, interactionDirection);
            const aimed = actors.raycastHit(interactionOrigin, interactionDirection, 30);
            if (aimed?.actor.hp && factions.relationship(session.faction, aimed.actor.faction ?? 'neutral') === 'hostile') {
              player.getEyePosition(interactionEye);
              interactionDirection.subVectors(aimed.point, interactionEye);
              const reach = interactionDirection.length();
              if (actors.raycast(interactionEye, interactionDirection.normalize(), reach + .12)?.key === aimed.actor.key) {
                target = aimed.actor;
              }
            }
          }
          foundationUi.showThreat(target);
        }
        cloneEffects.update(realDt);
        const quietMarkers = motionIsReduced();
        for (const c of clones.clones.values()) {
          const selected = c.id === clones.selectedCloneId;
          const reserve = c.id === clones.reserveCloneId;
          const markerRange = selected || reserve ? 50 : 22;
          cloneEffects.updateMarker(
            c.id,
            c.pos,
            c.status === 'dormant',
            selected,
            reserve,
            c.status === 'downed',
            c.scale,
            (activeAbility === 'clones' || selected || reserve) &&
              camera.position.distanceToSquared(c.pos) <= markerRange ** 2,
            quietMarkers
          );
        }

        // Remote Observation camera override
        const obs = clones.getObservedClone();
        if (clones.isObserving && obs) {
          const camDir = player.getForwardVector();
          const pivot = new THREE.Vector3(obs.pos.x, obs.pos.y + 0.55 * obs.scale, obs.pos.z);
          player.frameObserver(pivot, camDir, 3.2 * obs.scale, obs.collider);
        }

        if (activeAbility !== 'clones') {
          hud.updateCloneRosterOverlay(clones.getHudSnapshot(player.getCenterPos(), nowMs), false);
        }
      }
      if (gameMode === 'playing' && environmentDt > 0) {
        const matEvents = materialState.step(environmentDt);
        const fireFx = (fireEffects ?? (fireGrid.getCellCount() > 0 || matEvents.length > 0 ? new FireEffects(scene, assets.particles.smoke) : undefined));
        if (fireFx) fireEffects = fireFx;
        for (const ev of matEvents) {
          if (ev.kind === 'collapse') {
            audio.playStructuralCollapse();
            for (const pt of ev.collapsePositions ?? []) effects.spawnLandingDust(pt, 0.4, 'wood');
          } else if (ev.kind === 'steam' && fireFx) {
            fireFx.spawnSmoke(ev.position, new THREE.Vector3(0, 1.4, 0), 0.75, true, settings.fire.effectIntensity);
          } else if (ev.kind === 'melt') {
            const meltVol = ev.volume ?? 0.45;
            waterFlow.addVolume(ev.position.x, ev.position.z, meltVol, 0, 0);
            waterEffects.spawnSplashBurst(ev.position, 6, 2.2);
          }
        }
        waterFlow.step(environmentDt, fireGrid, materialState, (pos, s) => arena.splash(pos, s));
        if (activeAbility !== 'water') {
          waterEffects.update(environmentDt);
        }
        if (fireFx) {
          for (const id of materialState.getActiveStates()) {
            const st = materialState.getState(id);
            const ent = physics.entities.get(id);
            if (st?.burning && ent && !ent.temporallyFrozen && Math.random() < environmentDt * 6.5) {
              fireFx.spawnFlame(
                ent.currPos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.25, (Math.random() - 0.5) * 0.6)),
                new THREE.Vector3(state.windVector.x * 0.5, 1.5 + Math.random(), state.windVector.z * 0.5),
                settings.fire.blueFlame,
                0.35,
                'flame',
                settings.fire.effectIntensity
              );
              if (Math.random() < 0.35) {
                fireFx.spawnSmoke(ent.currPos.clone().add(new THREE.Vector3(0, 0.5, 0)), new THREE.Vector3(0, 1.1, 0), 0.85, false, settings.fire.effectIntensity);
              }
            }
          }
          fireGrid.step(
            environmentDt,
            settings.fire.spreadEnabled,
            state.windVector,
            materialState,
            physics,
            fireFx,
            settings.fire.blueFlame,
            settings.fire.effectIntensity
          );
          if (activeAbility !== 'fire') {
            fireFx.update(environmentDt, realDt, [], settings.fire.blueFlame, settings.fire.effectIntensity, settings.reducedFlashes || settings.reducedEffects);
          }
        }
      }
      if (gameMode === 'playing') time.record(physics.simulatedSeconds - worldStart, player.phaseState === 'solid');
      camera.getWorldDirection(cameraBearing);
      hud.updateMapPose({ x: feet.x, z: feet.z, heading: Math.atan2(cameraBearing.x, -cameraBearing.z) * 180 / Math.PI });
      if (gameMode === 'playing') {
        for (const contact of player.groundContacts) {
          if (contact.landing) {
            if (session.rules.playerDamage && contact.landingSpeed > 15) {
              hitControlled(noImpulse, Math.min(115, (contact.landingSpeed - 14) * 4) * (1 - session.stats.resistance));
            }
            audio.playGroundLanding(contact.surface, contact.strength);
            if (!settings.reducedEffects && contact.strength > .22) {
              effects.spawnLandingDust(contact.position, contact.strength, contact.surface === 'grass' ? 'concrete' : contact.surface);
              if (contact.strength > .68) effects.triggerFlightPressure(contact.strength * .21);
            }
          } else {
            audio.playSpeedFootstep(contact.surface, contact.strength * .38);
            if (!settings.reducedEffects && contact.strength > .5 && contact.surface === 'grass')
              effects.spawnLandingDust(contact.position, .095, 'concrete');
          }
        }
        player.groundContacts.length = 0;
        hud.setLocation(valleyLocation(feet));
        if (activeAbility !== 'time' || (!time.stopped && !time.rewinding)) audio.updateValley(state.windVector,state.rain,state.daylight,sheltered,camera.position,cameraBearing,
          state.thunder,state.storm > .5);
      }
    }
    renderer.domElement.classList.toggle('time-stopped', gameMode === 'playing' &&
      activeAbility === 'time' && time.stopped && !settings.reducedEffects && !settings.reducedFlashes);
    arena.showGroundCover(!spectralEffects.subsurfaceView || photo);
    const viewChanged = !lastRenderedPosition.equals(camera.position) || !lastRenderedRotation.equals(camera.quaternion) ||
      lastRenderedFov !== camera.fov;
    const skyUpdated = arena.consumeSkyUpdate();
    if (renderDirty || skyUpdated || viewChanged || capturePhoto || gameMode === 'playing' || menuScreen !== lastMenuScreen) {
      lastRenderedPosition.copy(camera.position);
      lastRenderedRotation.copy(camera.quaternion);
      lastRenderedFov = camera.fov;
      renderDirty = false;
      renderer.info.reset();
      if (gameMode === 'playing' && activeAbility !== 'portals' && portals.hasOpenPortals()) {
        portals.update(realDt, motionIsReduced());
      }
      arena.prepareView(camera,renderer,gameMode === 'playing');
      if (gameMode === 'playing' && activeAbility !== 'intangibility' && (activeAbility === 'portals' || portals.hasLinkedPair())) {
        portals.renderViews(renderer, scene, settings.quality);
      }
      effects.render();
      hud.setRenderStats(renderer.info.render.calls, renderer.info.render.triangles);
    }
    const defeatText = session.defeatedAt === null ? '' :
      session.rules.respawn === 'manual' ? 'Defeated · Backspace to respawn' :
      session.rules.respawn === 'delayed'
        ? `Defeated · Respawn in ${Math.max(0, Math.ceil(session.rules.respawnDelay - session.clock + session.defeatedAt))} s`
        : 'Eliminated';
    const outcome = scenarios.outcome;
    if (outcome && outcome !== lastEncounterOutcome && (outcome.result !== lastEncounterOutcome?.result ||
      outcome.seconds !== lastEncounterOutcome?.seconds || outcome.title !== lastEncounterOutcome?.title)) {
      audio.playInterfaceCue(outcome.result === 'Victory');
    }
    lastEncounterOutcome = outcome;
    foundationUi.update(nowMs, gameMode === 'playing' && !photo && !hud.cloneNetworkOpen, clones.activeBodyHp, clones.activeBodyMaxHp,
      clones.activeKey, scenarios.status(), outcome, defeatText, session.clock < blockUntil,
      nowMs < damageFeedbackUntil, settings);
    lastMenuScreen = menuScreen;
    if (capturePhoto) {
      capturePhoto = false;
      renderer.domElement.toBlob((blob) => {
        if (!blob) return;
        const link = document.createElement('a');
        link.download = 'field-zero.png';
        link.href = URL.createObjectURL(blob);
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      }, 'image/png');
    }
  };

  prefersReducedMotion.addEventListener('change', () => {
    player.cameraMotion = motionIsReduced() ? 0 : settings.cameraMotion;
    effects.cameraMotion = player.cameraMotion;
    player.updateSuperSpeedSettings(settings.superSpeed, motionIsReduced());
  });
  appRoot.querySelector('#boot-screen')?.remove();
  requestAnimationFrame(frame);
}

void bootstrap().catch((error: unknown) => {
  const root = document.getElementById('app');
  if (root) showFatalError(root, 'FIELD ZERO could not start', 'The world could not load. Reload the game to try again.', error);
});
