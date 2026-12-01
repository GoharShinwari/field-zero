import type { ActiveAbility } from './config';

type HudControl = readonly [key: string, action: string];
type HudControls = readonly HudControl[];

export type HudControlContext = Readonly<Partial<Record<string, HudControl>>>;

// Ability-specific inputs. Shared movement, combat and object interaction also have their own prompts.
export const abilityHudControls: Record<ActiveAbility, HudControls> = {
  dismantle: [
    ['Q', 'Tap cast / hold Focus'], ['LMB', 'Draw in Focus'], ['RMB', 'Change slash / undo'],
    ['Alt+Wheel', 'Change slash'], ['Alt+Q', 'Cast slash'], ['Alt+X', 'Omni cut count'],
  ],
  flight: [
    ['Q', 'Take off'], ['X', 'Air brake'], ['Shift', 'Boost'], ['WASD / Arrows', 'Steer'],
    ['Space', 'Rise'], ['Ctrl / C', 'Descend'],
  ],
  'super-speed': [
    ['Shift', 'Sprint'], ['Q', 'Perception'], ['Ctrl / C', 'Brake'], ['Space', 'Jump / wall jump'],
  ],
  teleport: [
    ['Q', 'Tap blink / hold aim'], ['G', 'Instant blink'], ['RMB', 'Cancel aim'],
    ['Alt', 'Air aim'], ['Alt+Wheel / [ ]', 'Air distance'],
    ['Y', 'Link passenger'], ['Shift+Y', 'Unlink passenger'], ['E', 'Carry / place'],
  ],
  swap: [
    ['Q', 'Tap swap / hold aim'], ['X', 'Select / swap pair'], ['Z', 'Repeat pair'], ['RMB', 'Cancel'],
  ],
  intangibility: [
    ['Q', 'Phase / materialize'], ['X', 'Selective / Full'], ['Space', 'Rise in Full'],
    ['Ctrl', 'Descend in Full'], ['E', 'Carry / place'],
  ],
  telekinesis: [
    ['Q', 'Tap grip / hold select'], ['LMB', 'Push / throw'], ['RMB', 'Release'],
    ['X', 'Field mode'], ['Wheel', 'Grip distance'], ['Alt+Mouse', 'Rotate'],
    ['Alt+X', 'Formation'], ['Alt+RMB', 'Slam'],
  ],
  fire: [
    ['LMB', 'Jab / stream'], ['RMB', 'Sweep / cancel'], ['Hold Q', 'Fire Wave'],
    ['X', 'Extinguish'], ['Alt+Wheel', 'Change form'], ['Alt+LMB', 'Sustain form'],
  ],
  air: [
    ['LMB', 'Gust / stream'], ['Hold RMB', 'Shield'], ['Hold Q', 'Cyclone'], ['X', 'Air Hop'],
  ],
  earth: [
    ['Q', 'Build'], ['Hold RMB', 'Draw / raise wall'], ['LMB', 'Shot / boulder'],
    ['X', 'Build / sculpt form'], ['Alt+Wheel', 'Height'], ['Hold Alt+Q', 'Sculpt terrain'],
  ],
  water: [
    ['Hold Q', 'Draw water'], ['LMB', 'Whip / jet'], ['RMB', 'Wave'],
    ['X', 'Freeze / thaw'], ['Alt+Wheel', 'Change form'], ['Alt+LMB', 'Sustain form'],
  ],
  portals: [
    ['LMB', 'Portal A'], ['RMB', 'Portal B / cancel'], ['Q', 'Change mount'], ['X', 'Close portals'],
    ['Wheel', 'Preview distance'], ['Shift+Wheel / [ ]', 'Opening size'], ['Alt+Mouse', 'Tilt preview'],
  ],
  size: [
    ['LMB', 'Grow'], ['RMB', 'Shrink'], ['Q', 'Change target'],
    ['X', 'Restore size'], ['[ ] / Alt+Wheel', 'Scale step'],
  ],
  lightning: [
    ['LMB', 'Bolt / arc'], ['RMB', 'Chain'], ['Hold Q', 'Sky Strike'], ['X', 'Pulse'],
  ],
  explosion: [
    ['LMB', 'Burst / charge'], ['RMB', 'Cone / cancel'], ['Q', 'Place charge'],
    ['Alt+Q', 'Toggle airburst'], ['[ ]', 'Airburst distance'], ['X', 'Detonate'],
    ['Shift+X / Alt+X', 'Clear charges'],
  ],
  time: [
    ['Q', 'Stop / resume time'], ['LMB', 'Freeze / thaw target'], ['Hold RMB', 'Rewind'],
    ['Wheel', 'Scrub rewind'], ['X', 'Cancel rewind / thaw all'],
    ['Alt+X', 'Rewind self'], ['Shift+X', 'Rewind target'],
  ],
  matter: [
    ['LMB', 'Apply'], ['X / Shift+X', 'Next / previous mode'], ['Alt+Wheel / [ ]', 'Technique'],
    ['Q', 'Area cast / field'], ['Shift+Q', 'Rebuild area'], ['RMB', 'Cancel'],
  ],
  limitless: [
    ['LMB', 'Tap cast / hold charge'], ['Q / 1–3', 'Technique'], ['Alt+Wheel', 'Output'],
    ['Alt+LMB', 'Radial Red'], ['X', 'Infinity'], ['RMB', 'Cancel'],
  ],
  clones: [
    ['Q', 'Tap clone / hold group'], ['Shift+Q', 'Recall all'], ['LMB', 'Manifest at aim'],
    ['RMB', 'Select / sleep'], ['N', 'Network'], ['1–6', 'Select body'],
    ['H', 'Inhabit'], ['X', 'Exchange'], ['O', 'Observe'], ['Z', 'Previous body'],
    ['[ ]', 'Cycle while observing'],
  ],
};

export const aimedHudControls = {
  focus: { Q: ['Release Q', 'Cast cuts'], LMB: ['Drag LMB', 'Draw cut'], RMB: ['RMB', 'Undo cut'] },
  flight: { Q: ['Q', 'End flight'] },
  perception: { Q: ['Q', 'Resume time'] },
  blink: { Q: ['Release Q', 'Blink'] },
  pair: { X: ['X', 'Swap pair'], RMB: ['RMB', 'Clear selection'] },
  phased: { Q: ['Q', 'Materialize'], Space: ['Space', 'Rise'], Ctrl: ['Ctrl', 'Descend'] },
  grip: { LMB: ['Hold LMB', 'Charge throw'] },
  fireWave: { 'Hold Q': ['Release Q', 'Cast wave'], RMB: ['RMB', 'Cancel'] },
  fireForm: { 'Alt+LMB': ['Hold Alt+LMB', 'Sustain form'] },
  cyclone: { 'Hold Q': ['Release Q', 'Cast Cyclone'] },
  construction: { 'Hold RMB': ['Hold RMB', 'Draw / release to build'], Q: ['Q', 'Exit building'], X: ['X', 'Build form'] },
  freeze: { X: ['X', 'Freeze'] },
  thaw: { X: ['X', 'Thaw'] },
  skyStrike: { 'Hold Q': ['Release Q', 'Call strike'] },
  blast: { LMB: ['Release LMB', 'Cast blast'], RMB: ['RMB', 'Cancel'] },
  rewind: { 'Hold RMB': ['Release RMB', 'Commit rewind'], X: ['X', 'Cancel rewind'] },
  stopped: { Q: ['Q', 'Resume time'] },
  limitless: { LMB: ['Release LMB', 'Cast'] },
  observe: { O: ['O', 'Exit observation'], H: ['H', 'Inhabit observed body'] },
} as const satisfies Record<string, HudControlContext>;

export function resolveAbilityHudControls(ability: ActiveAbility, context?: HudControlContext): HudControls {
  const controls = abilityHudControls[ability];
  return context ? controls.map((control) => context[control[0]] ?? control) : controls;
}
