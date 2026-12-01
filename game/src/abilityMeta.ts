import { ActiveAbility } from './config';
import { drawRegisteredAbilityPreview } from './abilityPreviews';

export interface AbilityTechnique {
  name: string;
  input: string[];
  summary: string;
}

export interface AbilityControlRow {
  keys: string[];
  action: string;
  tag?: 'Cast' | 'Alt' | 'Utility' | 'Move';
}

export interface AbilityDetailMeta {
  overview: string;
  techniques: AbilityTechnique[];
  controls: AbilityControlRow[];
  interactionTip: string;
}

export const ABILITY_META: Record<string, AbilityDetailMeta> = {
  dismantle: {
    overview: 'Send invisible blades through the world. Draw your own cuts in Focus or fire a quick slash from a distance.',
    techniques: [
      { name: 'Quick Slash', input: ['Tap Q'], summary: 'Instant sweeping spatial cut across the aimed target.' },
      { name: 'Focus Queue', input: ['Hold Q', 'Drag'], summary: 'Slows time into Focus and queues up to five custom cut lines.' },
      { name: 'Slice & Collapse', input: ['Release'], summary: 'Executes every queued cut sequentially, and can bring down weakened structures.' },
      { name: 'Cleave', input: ['RMB', 'Tap Q'], summary: 'Contact-range cut that adjusts to the resistance of the target.' },
      { name: 'Slash Barrage', input: ['RMB', 'Tap Q'], summary: 'Four staggered slashes spread through a narrow forward arc.' },
      { name: 'Spiderweb Cleave', input: ['RMB', 'Tap Q'], summary: 'Five branching cuts score editable ground and cut structures ahead.' },
      { name: 'Omnidirectional Slash', input: ['RMB', 'Tap Q', 'Alt+X'], summary: 'Cast five to eleven outward cuts in every direction. Alt+X adjusts the count.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Cast selected slash (Tap) / Enter Focus (Hold)', tag: 'Cast' },
      { keys: ['Drag LMB'], action: 'Draw a cut in Focus', tag: 'Cast' },
      { keys: ['RMB'], action: 'Cycle slash forms / Undo a cut in Focus', tag: 'Alt' },
      { keys: ['E'], action: 'Carry or place sliced debris', tag: 'Utility' },
    ],
    interactionTip: 'A roof can fall when its last support is cut.',
  },
  limitless: {
    overview: 'Draw objects inward with Blue, hurl them away with Red, or open a path through solid matter with Hollow Purple.',
    techniques: [
      { name: 'Cursed Lapse: Blue', input: ['1 / Q', 'LMB'], summary: 'Fire a sphere that forms an inward pull on impact or at the end of its range.' },
      { name: 'Reversal: Red', input: ['2', 'LMB'], summary: 'Release a repelling shockwave or launch a sphere that bursts outward.' },
      { name: 'Hollow Purple', input: ['3', 'Hold LMB'], summary: 'Launch a violet sphere that cuts a passage through destructible structures.' },
      { name: 'Infinity Barrier', input: ['X'], summary: 'Slows incoming debris before it reaches you.' },
    ],
    controls: [
      { keys: ['Q', '1–3'], action: 'Cycle or pick Blue / Red / Purple', tag: 'Cast' },
      { keys: ['LMB'], action: 'Tap or charge active technique', tag: 'Cast' },
      { keys: ['Alt', 'Wheel'], action: 'Set selected technique output', tag: 'Alt' },
      { keys: ['Alt', 'LMB'], action: 'Trigger radial Red burst', tag: 'Alt' },
      { keys: ['X'], action: 'Toggle Infinity passive field', tag: 'Utility' },
      { keys: ['RMB'], action: 'Release / cancel active manifestation', tag: 'Utility' },
    ],
    interactionTip: 'Hold the cast to build charge up to the selected output. Infinity slows incoming debris.',
  },
  fire: {
    overview: 'Shape flame into a jab, a sweeping arc, or a wave that clears the space around you.',
    techniques: [
      { name: 'Flame Jab', input: ['Tap LMB'], summary: 'Throw a quick burst of flame to set surfaces alight.' },
      { name: 'Fire Stream', input: ['Hold LMB'], summary: 'Continuous high-heat stream sustaining ignition across targets.' },
      { name: 'Sweeping Arc', input: ['RMB'], summary: 'Sweep flame across a wide arc.' },
      { name: 'Fire Wave', input: ['Hold Q'], summary: 'Charge a wave of flame that spreads around you.' },
      { name: 'Fire Whip', input: ['Alt+LMB'], summary: 'Steer a continuous heated ribbon with your aim.' },
      { name: 'Fire Wall & Ring', input: ['Alt+LMB'], summary: 'Sustain a line of flames or heat the space around you.' },
      { name: 'Fire Jets & Breath', input: ['Alt+LMB'], summary: 'Propel yourself with jets or scorch a broad cone at close range.' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Flame Jab (Tap) / Fire Stream (Hold)', tag: 'Cast' },
      { keys: ['RMB'], action: 'Sweeping Arc / Cancel charge', tag: 'Alt' },
      { keys: ['Hold Q'], action: 'Charge and release Fire Wave', tag: 'Cast' },
      { keys: ['Alt+Wheel', 'Alt+LMB'], action: 'Select and sustain a fire form', tag: 'Alt' },
      { keys: ['X'], action: 'Extinguish aimed or local flames', tag: 'Utility' },
      { keys: ['E'], action: 'Carry or toss ignited props', tag: 'Utility' },
    ],
    interactionTip: 'Fire can spread through flammable objects. Water can put it out.',
  },
  water: {
    overview: 'Draw water from the world, shape it into weapons or a shield, and freeze it into solid ice.',
    techniques: [
      { name: 'Draw Reserve', input: ['Hold Q'], summary: 'Pulls water ribbon supply from canals, puddles, or ambient moisture.' },
      { name: 'Water Whip / Jet', input: ['LMB'], summary: 'Lash with water or hold a steady jet.' },
      { name: 'Tidal Wave', input: ['Hold RMB'], summary: 'Charge a broad wave that sweeps objects away.' },
      { name: 'Phase Freeze', input: ['X'], summary: 'Freezes active water / wet targets into solid ice or thaws them back.' },
      { name: 'Water Arms', input: ['Alt+LMB'], summary: 'Draw a water tether to hold and steer an aimed loose object.' },
      { name: 'Water Ring', input: ['Alt+LMB'], summary: 'Orbit a ring to damp incoming props and extinguish nearby fires.' },
      { name: 'Water Sphere', input: ['Alt+LMB'], summary: 'Steer a mass drawn from the reserve and release it in a burst.' },
    ],
    controls: [
      { keys: ['Hold Q'], action: 'Draw water reserve from environment', tag: 'Cast' },
      { keys: ['LMB'], action: 'Water Whip (Tap) / Water Jet (Hold)', tag: 'Cast' },
      { keys: ['RMB'], action: 'Charge & unleash surging Wave', tag: 'Alt' },
      { keys: ['Alt+Wheel', 'Alt+LMB'], action: 'Select and sustain a water form', tag: 'Alt' },
      { keys: ['X'], action: 'Freeze / Thaw aimed water & ice', tag: 'Utility' },
      { keys: ['E'], action: 'Carry or place physical objects', tag: 'Utility' },
    ],
    interactionTip: 'Spent water can pool on the ground. Water also carries lightning between targets.',
  },
  earth: {
    overview: 'Raise stone from the ground. Build walls for cover or join paths and ramps to reach new heights.',
    techniques: [
      { name: 'Stone Shot & Boulder', input: ['LMB'], summary: 'Fire crisp stone slugs or excavate & hurl a real physics boulder.' },
      { name: 'Earth Wall', input: ['Hold RMB'], summary: 'Raise a solid destructible masonry barricade in front of the aim point.' },
      { name: 'Freeform Construction', input: ['Q', 'Hold RMB'], summary: 'Aim to draw solid stone. Start on an earlier piece to extend or build above it.' },
      { name: 'Terrain Sculpt', input: ['Hold Alt+Q'], summary: 'Raise ground or switch to crater sculpting with X outside construction.' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Stone Shot (Tap) / Raise & Throw Boulder (Hold)', tag: 'Cast' },
      { keys: ['Q'], action: 'Toggle Freeform Construction', tag: 'Cast' },
      { keys: ['Hold RMB'], action: 'Draw and release to finish, or raise a wall outside construction', tag: 'Alt' },
      { keys: ['X', 'Alt+Wheel'], action: 'Construction form and height', tag: 'Utility' },
      { keys: ['Hold Alt+Q'], action: 'Sculpt terrain. X toggles raise or crater outside construction', tag: 'Cast' },
      { keys: ['E'], action: 'Carry or place raised stone blocks', tag: 'Utility' },
    ],
    interactionTip: 'Start on dry ground or on an existing formation. A span can fall if it loses its support.',
  },
  air: {
    overview: 'Strike with pressure, catch incoming debris in a shield, or pull loose objects into a cyclone.',
    techniques: [
      { name: 'Palm Gust & Wind Stream', input: ['LMB'], summary: 'Punch light debris backward or sustain directional airflow.' },
      { name: 'Air Shield', input: ['Hold RMB'], summary: 'Deflects incoming projectiles and cushions velocity around you.' },
      { name: 'Cyclone Vortex', input: ['Hold Q'], summary: 'Anchors a rotating low-pressure funnel hoisting nearby props.' },
      { name: 'Air Burst Hop', input: ['X'], summary: 'Instant vertical wind impulse for rooftop vaults and midair chains.' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Palm Gust (Tap) / Sustained Wind (Hold)', tag: 'Cast' },
      { keys: ['Hold RMB'], action: 'Maintain frontal Air Shield', tag: 'Alt' },
      { keys: ['Hold Q'], action: 'Form swirling Cyclone Vortex', tag: 'Cast' },
      { keys: ['X'], action: 'Air Burst vertical hop impulse', tag: 'Move' },
      { keys: ['E'], action: 'Carry / Toss props into currents', tag: 'Utility' },
    ],
    interactionTip: 'A cyclone can pick up fragments and flaming debris.',
  },
  telekinesis: {
    overview: 'Grip objects from a distance, hold several in formation, and hurl them with a gesture.',
    techniques: [
      { name: 'Grip Lock', input: ['Tap Q'], summary: 'Toggles suspension lock on the targeted prop or debris block.' },
      { name: 'Multi-Target Sweep', input: ['Hold Q'], summary: 'Gathers up to eight nearby physical bodies under unified control.' },
      { name: 'Kinetic Field', input: ['X'], summary: 'Generates a surrounding levitation envelope orbiting close props.' },
      { name: 'Formation & Psychic Slam', input: ['Alt+X', 'Alt+RMB'], summary: 'Arrange controlled objects or drive the group into the ground.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Lock/Release (Tap) / Multi-select sweep (Hold)', tag: 'Cast' },
      { keys: ['LMB'], action: 'Push or Charge-Throw held targets', tag: 'Cast' },
      { keys: ['RMB'], action: 'Gentle release / Drop held objects', tag: 'Alt' },
      { keys: ['Wheel'], action: 'Push or pull grip distance', tag: 'Utility' },
      { keys: ['Alt', 'Mouse'], action: 'Inspect & rotate suspended mass', tag: 'Alt' },
      { keys: ['X'], action: 'Toggle Kinetic Orbit Field', tag: 'Utility' },
      { keys: ['Alt+X', 'Alt+RMB'], action: 'Change formation / Slam held targets', tag: 'Alt' },
    ],
    interactionTip: 'Secured structures resist the pull. Heavy objects take more of your lifting capacity.',
  },
  teleport: {
    overview: 'Blink to a visible foothold or aim into open air. Take a linked passenger along when there is room.',
    techniques: [
      { name: 'Quick Spatial Fold', input: ['Tap Q'], summary: 'Zero-windup blink directly onto the aimed surface.' },
      { name: 'Precision Aim Preview', input: ['Hold Q'], summary: 'Shows exact clearance ghost before committing arrival.' },
      { name: '3D Air Blink', input: ['Alt'], summary: 'Blinks cleanly into open airspace using tunable distance.' },
      { name: 'Contact Blink', input: ['Y'], summary: 'Link an eligible actor or a loose assembly. Everyone needs room at the same destination.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Quick Blink (Tap) / Precision Aim (Hold)', tag: 'Cast' },
      { keys: ['Alt'], action: 'Switch aim to 3D Air Blink distance', tag: 'Alt' },
      { keys: ['Alt', 'Wheel'], action: 'Tune Air Blink distance', tag: 'Utility' },
      { keys: ['Y / Shift+Y'], action: 'Link a nearby passenger / Unlink', tag: 'Utility' },
      { keys: ['E'], action: 'Carry object along through blink', tag: 'Utility' },
    ],
    interactionTip: 'Hold the cast to check your destination. Keep your momentum on arrival if you choose that setting.',
  },
  swap: {
    overview: 'Trade places with a target or mark two objects and exchange them from a distance.',
    techniques: [
      { name: 'Self Exchange', input: ['Tap / Hold Q'], summary: 'Swap your exact foothold with an object, vehicle, or NPC.' },
      { name: 'Remote Pair', input: ['X → X'], summary: 'Lock Target A then aim at Target B to transpose them remotely.' },
      { name: 'Repeat Pair', input: ['Z'], summary: 'Instantly re-swap your most recent successful pair (Self or Remote) at their current positions.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Self Swap (Tap) / Two-Slot Preview (Hold)', tag: 'Cast' },
      { keys: ['X'], action: 'Lock Remote A / Exchange with B', tag: 'Cast' },
      { keys: ['Z'], action: 'Repeat last successful Self or Remote pair', tag: 'Alt' },
      { keys: ['RMB'], action: 'Cancel active lock or preview', tag: 'Utility' },
      { keys: ['E', 'LMB'], action: 'Carry & throw props to swap mid-flight', tag: 'Utility' },
    ],
    interactionTip: 'Swap with a thrown object to reach its height. Both destinations need room.',
  },
  flight: {
    overview: 'Take to the air, hover over the district, or boost through a clear route.',
    techniques: [
      { name: 'Aerial Toggle', input: ['Q'], summary: 'Transition seamlessly between ground footing and zero-gravity hover.' },
      { name: 'Supersonic Boost', input: ['Shift'], summary: 'Engage slipstream thrust along your look vector.' },
      { name: 'Air Brake', input: ['X'], summary: 'Bleed full aerial velocity instantly to line up precision casts.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Toggle Flight on / off', tag: 'Move' },
      { keys: ['W / S / A / D'], action: 'Steer along camera direction', tag: 'Move' },
      { keys: ['Space / C'], action: 'Ascend / Descend altitude', tag: 'Move' },
      { keys: ['Shift / X'], action: 'Boost / Instant Air Brake', tag: 'Move' },
    ],
    interactionTip: 'Slow down before landing. High-speed impacts can break thin walls and leave real debris.',
  },
  'super-speed': {
    overview: 'Outrun traffic, cross water at speed, and use Accelerated Perception to slow the world around you.',
    techniques: [
      { name: 'Hyper Sprint & Drift', input: ['Shift', 'WASD'], summary: 'Accelerate up to 100 m/s with sonic wake and collision plow.' },
      { name: 'Perception Mode', input: ['Q'], summary: 'Drops external world time while keeping your sprint, turning, and input at full speed.' },
      { name: 'Wall & Water Run', input: ['Shift'], summary: 'Maintain speed into vertical walls or across open harbor water to run effortlessly.' },
    ],
    controls: [
      { keys: ['Shift'], action: 'Engage Super Speed sprint', tag: 'Move' },
      { keys: ['Q'], action: 'Toggle Perception Mode (World slow-mo)', tag: 'Cast' },
      { keys: ['Ctrl / C'], action: 'Hard traction slide brake', tag: 'Move' },
      { keys: ['Space'], action: 'Momentum-boosted leap / Wall jump', tag: 'Move' },
      { keys: ['E', 'LMB'], action: 'Scoop, carry, and throw props at speed', tag: 'Utility' },
    ],
    interactionTip: 'Speed carries into your jumps and turns. Brake for a tight corner, or keep moving to run across water.',
  },
  intangibility: {
    overview: 'Pass through walls and debris. Switch to Full Phase to move freely above or below ground.',
    techniques: [
      { name: 'Selective Phase', input: ['Q'], summary: 'Keep solid ground footing while walking seamlessly through vertical walls.' },
      { name: 'Full Ghost Phase', input: ['X'], summary: 'Desolidify vertically too — rise and sink cleanly through floors and roofs.' },
      { name: 'Carried Phase', input: ['E'], summary: 'Extend spectral phase to carried objects to stash them behind locked barriers.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Phase / Materialize (or Escape stuck)', tag: 'Cast' },
      { keys: ['X'], action: 'Toggle Selective vs Full vertical phase', tag: 'Alt' },
      { keys: ['Space / Ctrl'], action: 'Rise / Sink through decks in Full phase', tag: 'Move' },
      { keys: ['E'], action: 'Extend phase to held object', tag: 'Utility' },
    ],
    interactionTip: 'Materialization policy determines what happens if you return to solid form inside an obstacle.',
  },
  portals: {
    overview: 'Open two linked passages. Step through either side and bring loose objects or other characters along.',
    techniques: [
      { name: 'Linked Apertures A ⇄ B', input: ['LMB', 'RMB'], summary: 'Live oblique-clipped camera windows showing true opposite-side space.' },
      { name: 'Two-Sided Crossing', input: ['Walk / Throw'], summary: 'Step or throw physics bodies through free-standing portals from either front or back face.' },
      { name: 'Surface or Free Mount', input: ['Q'], summary: 'Toggle mounting onto walls/floors (`Surface`) or hovering in open air (`Free`).' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Place Portal A (Hold to preview & rotate)', tag: 'Cast' },
      { keys: ['RMB'], action: 'Place Portal B (or Cancel preview)', tag: 'Cast' },
      { keys: ['Q'], action: 'Toggle Surface-Mounted vs Free-Standing', tag: 'Alt' },
      { keys: ['X'], action: 'Collapse active portal pair', tag: 'Utility' },
      { keys: ['Wheel / [ ]'], action: 'Adjust free distance & aperture size', tag: 'Utility' },
    ],
    interactionTip: 'Try pairing a portal at ground level with one high above it. Fast arrivals keep momentum when the exit is clear.',
  },
  size: {
    overview: 'Shrink yourself to slip into tight spaces, grow to clear obstacles, or change the size of a loose object.',
    techniques: [
      { name: 'Target Mode Switch', input: ['Q'], summary: 'Alternate between resizing aimed objects or transforming your own body.' },
      { name: 'Continuous Growth / Shrink', input: ['LMB', 'RMB'], summary: 'Smoothly expand or compress scale with clearance checks and growth push.' },
      { name: 'Baseline Restore', input: ['X'], summary: 'Snap current target (or yourself) immediately back to 1.00×.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Switch Target Mode (Object ↔ Self)', tag: 'Cast' },
      { keys: ['LMB / RMB'], action: 'Grow / Shrink active target', tag: 'Cast' },
      { keys: ['[ ] / Alt+Wheel'], action: 'Step scale discreetly', tag: 'Utility' },
      { keys: ['X'], action: 'Restore 1.00× baseline scale', tag: 'Utility' },
      { keys: ['E'], action: 'Pick up shrunk props or lift scaled mass', tag: 'Utility' },
    ],
    interactionTip: 'Check your surroundings before growing. A smaller object is easier to fit through narrow spaces.',
  },
  lightning: {
    overview: 'Cast a bolt, hold a continuous arc, or call a strike down from above.',
    techniques: [
      { name: 'Bolt & Continuous Arc', input: ['LMB'], summary: 'Snap pinpoint high-velocity discharge or tether sustained arc lightning.' },
      { name: 'Conductive Chain', input: ['RMB'], summary: 'Jump across wet surfaces and metal vehicles, steel trusses, or drums.' },
      { name: 'Orbital Sky Strike', input: ['Hold Q'], summary: 'Paint ground impact zone and call down a shattering overhead bolt.' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Bolt (Tap) / Continuous Arc (Hold)', tag: 'Cast' },
      { keys: ['RMB'], action: 'Chain Lightning across conductive metal', tag: 'Alt' },
      { keys: ['Hold Q'], action: 'Aim and call down Sky Strike', tag: 'Cast' },
      { keys: ['X'], action: 'Local defensive Electrical Pulse', tag: 'Utility' },
      { keys: ['E'], action: 'Reposition metal conductors before casting', tag: 'Utility' },
    ],
    interactionTip: 'Metal and water carry lightning to targets beyond the first strike.',
  },
  explosion: {
    overview: 'Burst a target, shape a directed blast, or place charges and set them off together.',
    techniques: [
      { name: 'Point & Charged Blast', input: ['LMB'], summary: 'Fast localized rupture (Tap) or deeply occluding shock blast (Hold).' },
      { name: 'Directional Blast Cone', input: ['RMB'], summary: 'Focus explosive pressure along a forward corridor to breach walls.' },
      { name: 'Sticky & Airburst Charges', input: ['Q', 'X'], summary: 'Plant up to 6 timed/manual demolition charges and trigger chain blasts.' },
    ],
    controls: [
      { keys: ['LMB'], action: 'Point Burst (Tap) / Charged Blast (Hold)', tag: 'Cast' },
      { keys: ['RMB'], action: 'Directional Cone Blast (or Cancel charge)', tag: 'Alt' },
      { keys: ['Q / Alt+Q'], action: 'Plant Sticky Charge / Midair Airburst', tag: 'Cast' },
      { keys: ['X / Shift+X'], action: 'Detonate planted charges / Clear all', tag: 'Utility' },
      { keys: ['E'], action: 'Carry & throw rigged explosive barrels/crates', tag: 'Utility' },
    ],
    interactionTip: 'Charges can attach to moving objects. Clear the area before triggering them.',
  },
  time: {
    overview: 'Stop the world, freeze a single target, or rewind recent events.',
    techniques: [
      { name: 'Global Time Stop', input: ['Q'], summary: 'Suspends external physics, gravity, fire, and falling structures while you move freely.' },
      { name: 'Selective Object Freeze', input: ['LMB'], summary: 'Lock individual vehicles or debris in midair without stopping the world.' },
      { name: 'Temporal Rewind Scrub', input: ['Hold RMB', 'Wheel'], summary: 'Preview golden historical silhouettes and scrub physics back up to 20 seconds.' },
      { name: 'Personal Rewind', input: ['Alt+X'], summary: 'Return the same body to a recent clear pose and recover recent health.' },
      { name: 'Object Rewind', input: ['Shift+X'], summary: 'Rewind one intact loose object to a clear historical pose.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Stop / Resume world time', tag: 'Cast' },
      { keys: ['LMB'], action: 'Freeze / Resume aimed loose object', tag: 'Cast' },
      { keys: ['Hold RMB', 'Wheel'], action: 'Preview & scrub timeline (Release to commit)', tag: 'Alt' },
      { keys: ['X'], action: 'Cancel rewind or unfreeze all selective locks', tag: 'Utility' },
      { keys: ['Alt+X / Shift+X'], action: 'Rewind your body / Rewind the aimed object', tag: 'Alt' },
      { keys: ['E'], action: 'Adjust frozen objects while suspended', tag: 'Utility' },
    ],
    interactionTip: 'Rewind can restore earlier objects and positions. Put down anything you are carrying first.',
  },
  matter: {
    overview: 'Rebuild broken objects, reshape solids, or join loose objects into a single moving piece.',
    techniques: [
      { name: 'Reconstruction & World Repair', input: ['Reconstruction', 'LMB / Shift+Q'], summary: 'Reverse demolition locally or restore whole destroyed landmarks & NPCs cleanly.' },
      { name: 'Disassembly & Reshaping', input: ['Disassembly / Reshape'], summary: 'Break assemblies along joints or extrude slabs, pillars, and spans.' },
      { name: 'Matter Wave & Sustaining Field', input: ['Wave / Field'], summary: 'Sweep rolling repair fronts across ravaged city blocks.' },
      { name: 'Ground Eruption', input: ['Structure', 'LMB / Q'], summary: 'Raise source-backed stone spikes and launch nearby loose bodies.' },
      { name: 'Fusion', input: ['Structure', 'LMB'], summary: 'Fuse two touching loose objects of the same material or separate the fused assembly.' },
      { name: 'Mend', input: ['Reconstruction', 'LMB / Q'], summary: 'Restore an eligible actor at contact range, or heal your own body.' },
    ],
    controls: [
      { keys: ['X / Shift+X'], action: 'Cycle 6 Matter Modes', tag: 'Cast' },
      { keys: ['Alt+Wheel / [ ]'], action: 'Select technique variant within mode', tag: 'Utility' },
      { keys: ['LMB'], action: 'Target & apply single-focus cast', tag: 'Cast' },
      { keys: ['Q / Shift+Q'], action: 'Sustained Field / District-wide Repair', tag: 'Alt' },
      { keys: ['RMB'], action: 'Cancel active wave or preview', tag: 'Utility' },
    ],
    interactionTip: 'Repairs may need room for the original shape. Fusion joins touching objects made of the same material.',
  },
  clones: {
    overview: 'Manifest other bodies, leave them with orders, and inhabit or observe through them from a distance.',
    techniques: [
      { name: 'Manifest', input: ['Q / LMB'], summary: 'Create physical duplicates around you or directly at the aimed surface.' },
      { name: 'Inhabit', input: ['H / N → Inhabit'], summary: 'Instantly transfer consciousness to any selected living clone. The active body idobject shifts — not your position.' },
      { name: 'Exchange', input: ['X / N → Exchange'], summary: 'Swap physical positions with a selected clone. Your idobject stays in the same body; only locations exchange.' },
      { name: 'Dormancy', input: ['RMB / N → Sleep'], summary: 'Put inactive bodies to rest. They remain physically present, subject to gravity and damage, until awakened.' },
      { name: 'Observe', input: ['O / N → Observe'], summary: 'View another body\'s perspective without transferring control. Exit or inhabit from the observed view.' },
      { name: 'Recall', input: ['Shift+Q / N'], summary: 'Order all connected bodies to converge on the active body\'s position.' },
      { name: 'Rejoin', input: ['N → Rejoin'], summary: 'Dissolve selected or all inactive clones cleanly, releasing all physics resources.' },
    ],
    controls: [
      { keys: ['Q'], action: 'Manifest clone (Tap) / Manifest group (Hold)', tag: 'Cast' },
      { keys: ['LMB'], action: 'Targeted manifest at aimed surface', tag: 'Cast' },
      { keys: ['RMB'], action: 'Select aimed clone / Toggle sleep', tag: 'Alt' },
      { keys: ['N'], action: 'Open Consciousness Network panel', tag: 'Utility' },
      { keys: ['1–6'], action: 'Select clone by roster index', tag: 'Utility' },
      { keys: ['H'], action: 'Inhabit selected clone (transfer consciousness)', tag: 'Cast' },
      { keys: ['X'], action: 'Exchange positions with selected clone', tag: 'Alt' },
      { keys: ['O'], action: 'Observe selected clone\'s perspective', tag: 'Alt' },
      { keys: ['Z'], action: 'Return to previous body', tag: 'Utility' },
    ],
    interactionTip: 'Each body has its own health. A reserve body can take over if your current body falls.',
  },
  'ten-shadows': {
    overview: 'Summon shadow creatures with distinct roles.',
    techniques: [
      { name: 'Shadow Manifestation', input: ['Planned'], summary: 'Summon and command distinct shikigami directly out of ground shadows.' },
    ],
    controls: [],
    interactionTip: '',
  },
  'shadow-monarch': {
    overview: 'Raise fallen opponents into an army under your command.',
    techniques: [
      { name: 'Arise & Redeploy', input: ['Planned'], summary: 'Extract, store, and issue tactical group orders to shadow soldiers.' },
    ],
    controls: [],
    interactionTip: '',
  },
};

export function renderKeycaps(keys: string[]): string {
  return keys
    .map((group) => {
      const parts = group.split(/\s*(\+|\/)\s*/);
      return parts
        .map((part) => {
          if (part === '+' || part === '/') return `<span class="key-sep">${part}</span>`;
          return `<kbd class="fz-key">${part.trim()}</kbd>`;
        })
        .join('');
    })
    .join('<span class="key-then">·</span>');
}

export function drawAbilityPreview(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  abilityId: ActiveAbility | string,
  accentHex: string,
  timeSec: number,
  reducedMotion: boolean,
  techniqueId?: string
): void {
  drawRegisteredAbilityPreview(ctx, w, h, abilityId, accentHex, timeSec, reducedMotion, techniqueId);
}
