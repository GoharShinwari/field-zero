import * as THREE from 'three';

export const WEATHER = {
  clear: { name: 'Clear', cloud: .12, rain: 0, fog: .06, storm: 0 },
  'partly-cloudy': { name: 'Partly cloudy', cloud: .42, rain: 0, fog: .11, storm: 0 },
  overcast: { name: 'Overcast', cloud: .84, rain: 0, fog: .21, storm: 0 },
  rain: { name: 'Rain', cloud: .92, rain: .57, fog: .32, storm: 0 },
  thunderstorm: { name: 'Thunderstorm', cloud: 1, rain: .94, fog: .48, storm: 1 },
  fog: { name: 'Fog', cloud: .55, rain: 0, fog: .86, storm: 0 },
} as const;
export type Weather = keyof typeof WEATHER;

export interface WorldPreferences {
  version: 1;
  timeMinutes: number;
  cycleEnabled: boolean;
  dayLengthMinutes: number;
  weather: Weather;
  windStrength: number;
  windHeadingDeg: number;
  fogOverride: number | null;
  rainOverride: number | null;
  sunlightMultiplier: number;
}

export const DEFAULT_WORLD: WorldPreferences = {
  version: 1, timeMinutes: 990, cycleEnabled: false, dayLengthMinutes: 30, weather: 'clear',
  windStrength: .2, windHeadingDeg: 240, fogOverride: null, rainOverride: null, sunlightMultiplier: 1,
};

export function parseWorldPreferences(value: unknown): WorldPreferences {
  if (!value || typeof value !== 'object') return { ...DEFAULT_WORLD };
  const p = value as Partial<WorldPreferences>;
  const num = (n: unknown, min: number, max: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n) ? THREE.MathUtils.clamp(n, min, max) : fallback;
  return {
    version: 1,
    timeMinutes: num(p.timeMinutes, 0, 1439, 990),
    cycleEnabled: p.cycleEnabled === true,
    dayLengthMinutes: num(p.dayLengthMinutes, 5, 120, 30),
    weather: typeof p.weather === 'string' && Object.hasOwn(WEATHER, p.weather) ? p.weather : 'clear',
    windStrength: num(p.windStrength, 0, 1, .2),
    windHeadingDeg: num(p.windHeadingDeg, 0, 359, 240),
    fogOverride: typeof p.fogOverride === 'number' && Number.isFinite(p.fogOverride) ? num(p.fogOverride, 0, 1, 0) : null,
    rainOverride: typeof p.rainOverride === 'number' && Number.isFinite(p.rainOverride) ? num(p.rainOverride, 0, 1, 0) : null,
    sunlightMultiplier: num(p.sunlightMultiplier, .5, 1.5, 1),
  };
}

export class EnvironmentState {
  public preferences: WorldPreferences;
  public minute = 990;
  public elapsed = 0;
  public cloud = 0;
  public rain = 0;
  public fog = 0;
  public storm = 0;
  public wetness = 0;
  public daylight = 1;
  public twilight = 0;
  public flash = 0;
  public thunder = false;
  public readonly sunDirection = new THREE.Vector3();
  public readonly lightDirection = new THREE.Vector3();
  public readonly windVector = new THREE.Vector3();
  public readonly horizon = new THREE.Color();
  public readonly zenith = new THREE.Color();
  private readonly color = new THREE.Color();
  private stormAge = 0;
  private thunderIn = -1;

  constructor(prefs: WorldPreferences) {
    this.preferences = prefs;
    this.apply(prefs, true);
  }

  public apply(prefs: WorldPreferences, setClock: boolean): void {
    this.preferences = prefs;
    if (setClock) this.minute = prefs.timeMinutes;
    const weather = WEATHER[prefs.weather];
    this.cloud = weather.cloud;
    this.rain = prefs.rainOverride ?? weather.rain;
    this.fog = prefs.fogOverride ?? weather.fog;
    this.storm = weather.storm;
    this.wetness = this.rain * .84;
    if (!this.storm) {
      this.stormAge = this.flash = 0;
      this.thunderIn = -1;
    }
    this.update(0, false);
  }

  public snapshotClock() {
    return { minute: this.minute, elapsed: this.elapsed, flash: this.flash,
      stormAge: this.stormAge, thunderIn: this.thunderIn };
  }

  public restoreClock(clock: ReturnType<EnvironmentState['snapshotClock']>): void {
    this.minute = clock.minute;
    this.elapsed = clock.elapsed;
    this.flash = clock.flash;
    this.stormAge = clock.stormAge;
    this.thunderIn = clock.thunderIn;
    this.update(0, false);
  }

  public update(dt: number, reduceFlashes: boolean): void {
    const p = this.preferences;
    this.elapsed += dt;
    if (p.cycleEnabled) this.minute = (this.minute + dt * 24 / p.dayLengthMinutes) % 1440;
    const orbit = (this.minute - 360) * Math.PI / 720;
    this.sunDirection.set(Math.cos(orbit) * .82, Math.sin(orbit) * .88, .42).normalize();
    this.daylight = THREE.MathUtils.smoothstep(this.sunDirection.y, -.12, .19);
    this.twilight = (1 - THREE.MathUtils.smoothstep(Math.abs(this.sunDirection.y), .02, .41)) * (1 - this.cloud * .65);
    this.lightDirection.copy(this.sunDirection);
    if (this.sunDirection.y < 0) this.lightDirection.negate().setZ(.32).normalize();
    const angle = THREE.MathUtils.degToRad(p.windHeadingDeg);
    const strength = p.windStrength * (.87 + Math.sin(this.elapsed * .74) * .13) + this.storm * .18;
    this.windVector.set(Math.sin(angle) * strength, 0, -Math.cos(angle) * strength);
    this.horizon.setHex(0x23324d).lerp(this.color.setHex(0xdce2cb), this.daylight)
      .lerp(this.color.setHex(0xe29c77), this.twilight * .7)
      .lerp(this.color.setHex(this.daylight > .4 ? 0xa1afb0 : 0x30394a), this.cloud * .55 + this.fog * .20);
    this.zenith.setHex(0x101932).lerp(this.color.setHex(0x79abc8), this.daylight)
      .lerp(this.color.setHex(this.daylight > .4 ? 0x73818f : 0x242b44), this.cloud * .75);

    this.thunder = false;
    if (this.storm && dt > 0) {
      this.stormAge += dt;
      if (this.stormAge > 13 + Math.sin(this.elapsed * .19) * 3) {
        this.stormAge = 0;
        this.flash = reduceFlashes ? 0 : .66;
        this.thunderIn = 1.05;
      }
      if (this.thunderIn >= 0) {
        this.thunderIn -= dt;
        this.thunder = this.thunderIn < 0;
      }
    }
    this.flash = reduceFlashes ? 0 : Math.max(0, this.flash - dt * 3.7);
  }
}

export class RainVolume {
  private readonly lines: THREE.LineSegments;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly points = new Float32Array(560 * 6);
  private readonly seeds = new Float32Array(560 * 3);
  private count = 560;

  constructor(group: THREE.Group) {
    for (let i = 0; i < this.seeds.length; i++) this.seeds[i] = (Math.sin(i * 173.97 + 1.3) * 43758.54) % 1;
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.points, 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(this.geometry, new THREE.LineBasicMaterial({
      color: 0xb0bfd2, transparent: true, depthWrite: false, opacity: .30, toneMapped: false,
    }));
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    group.add(this.lines);
  }

  public get reflectionObject(): THREE.Object3D { return this.lines; }

  public quality(quality: string): void {
    this.count = quality === 'low' ? 210 : quality === 'medium' ? 370 : 560;
  }

  public update(state: EnvironmentState, camera: THREE.Vector3, sheltered: boolean): void {
    this.lines.visible = !sheltered && state.rain > .005;
    if (!this.lines.visible) return;
    const count = Math.ceil(this.count * (.23 + state.rain * .77));
    const { x: wx, z: wz } = state.windVector;
    const wrap = (x: number, n: number) => x - Math.floor(x / n) * n;
    for (let i = 0; i < count; i++) {
      const seed = i * 3, p = i * 6;
      const x = wrap(this.seeds[seed] * 35 + state.elapsed * wx * 3 - camera.x, 35) - 17.5;
      const y = wrap(this.seeds[seed + 1] * 23 - state.elapsed * (17 + i % 5) - camera.y, 23) - 10;
      const z = wrap(this.seeds[seed + 2] * 35 + state.elapsed * wz * 3 - camera.z, 35) - 17.5;
      this.points[p] = x; this.points[p + 1] = y; this.points[p + 2] = z;
      this.points[p + 3] = x - wx * .21; this.points[p + 4] = y + .65 + (i % 4) * .13;
      this.points[p + 5] = z - wz * .21;
    }
    this.geometry.setDrawRange(0, count * 2);
    this.geometry.attributes.position.needsUpdate = true;
    this.lines.position.copy(camera);
  }
}
