export const LIMITLESS_RANGES = [
  { key: 'blueRange', label: 'Blue orb range', min: 10, max: 80, step: 1, initial: 35, unit: ' m' },
  { key: 'blueRadius', label: 'Blue charged radius', min: 2, max: 25, step: 0.5, initial: 15, unit: ' m' },
  { key: 'blueStrength', label: 'Blue convergence', min: 0.25, max: 3, step: 0.05, initial: 1, unit: '×' },
  { key: 'blueDuration', label: 'Blue charged duration', min: 0.5, max: 8, step: 0.1, initial: 3.5, unit: ' s' },
  { key: 'redSpeed', label: 'Red orb speed', min: 30, max: 120, step: 1, initial: 90, unit: ' m/s' },
  { key: 'redRange', label: 'Red orb range', min: 20, max: 100, step: 1, initial: 65, unit: ' m' },
  { key: 'redRadius', label: 'Red charged burst radius', min: 3, max: 16, step: 0.5, initial: 10, unit: ' m' },
  { key: 'redStrength', label: 'Red repulsion', min: 0.25, max: 3, step: 0.05, initial: 1, unit: '×' },
  { key: 'redCone', label: 'Red tap cone half-angle', min: 15, max: 60, step: 1, initial: 35, unit: '°' },
  { key: 'purpleRadius', label: 'Purple charged bore radius', min: 1.5, max: 4, step: 0.1, initial: 3.5, unit: ' m' },
  { key: 'purpleRange', label: 'Purple charged range', min: 35, max: 120, step: 1, initial: 100, unit: ' m' },
  { key: 'effectIntensity', label: 'Spatial effects', min: 0.25, max: 1.5, step: 0.05, initial: 1, unit: '×' },
] as const;

export const LIMITLESS_TOGGLES = [
  { key: 'blueStructure', label: 'Blue structural stress', initial: true },
  { key: 'blueOcclusion', label: 'Blue respects solid cover', initial: true },
  { key: 'blueSelf', label: 'Blue pulls the caster', initial: false },
  { key: 'redStructure', label: 'Red structural damage', initial: true },
  { key: 'redRecoil', label: 'Red caster recoil', initial: false },
  { key: 'infinityDebris', label: 'Infinity slows small debris', initial: true },
  { key: 'infinityOutline', label: 'Show Infinity outline', initial: false },
  { key: 'cameraShake', label: 'Spatial cast camera shake', initial: true },
] as const;

type RangeKey = typeof LIMITLESS_RANGES[number]['key'];
type ToggleKey = typeof LIMITLESS_TOGGLES[number]['key'];
export type PurpleMode = 'carve' | 'erase' | 'fragment';
export type LimitlessSettings = Record<RangeKey, number> & Record<ToggleKey, boolean> & { purpleMode: PurpleMode };

export function parseLimitlessSettings(raw?: Partial<LimitlessSettings>): LimitlessSettings {
  const result = {} as LimitlessSettings;
  for (const { key, min, max, initial } of LIMITLESS_RANGES) {
    const value = raw?.[key];
    result[key] = typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : initial;
  }
  for (const { key, initial } of LIMITLESS_TOGGLES) {
    const value = raw?.[key];
    result[key] = typeof value === 'boolean' ? value : initial;
  }
  result.purpleMode = raw?.purpleMode === 'erase' || raw?.purpleMode === 'fragment' ? raw.purpleMode : 'carve';
  return result;
}

export const EXTREME_LIMITLESS_SETTINGS = parseLimitlessSettings({
  blueRange: 65, blueRadius: 23, blueStrength: 2.5, blueDuration: 6,
  redSpeed: 115, redRange: 95, redRadius: 15, redStrength: 2.5, purpleRadius: 4, purpleRange: 120,
});
