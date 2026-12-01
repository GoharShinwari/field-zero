# Breakwater District expansion

## District layout

Breakwater occupies a 500 × 500 m terrain grid. Roads and trails connect the original Test Yard, Transfer Hall, Load Tower, and East Quay to the new districts. The authored activity concentrates along the roads, waterfront, and trails.

| District | Places and objects |
|---|---|
| Market Square | Market Arcade, Exchange Building, Harbor Press and Union Hall. Connected sidewalks and crossing markings, curbside parking, café seating, public planters, imported storefronts and roof access. |
| Larch Terrace | Four furnished apartment buildings with working balconies, a residential garden, and crossings |
| Signal Park | Half court with a throwable basketball and an open, supported rim, plus seating and a path from the crossing |
| East Quay | Channel-side promenade and a two-pier lookout deck with support-linked guards |
| North Freight | Enterable freight and machine sheds with clerestory glazing, collision-checked sliding cargo doors, a supported steel loading gantry, and marked approaches |
| Pilot Basin | Facade modules and furnishings at Pilot Station, a linked promenade, the Pilot Link bridge, waterfront seating, bollards and the public pier |
| Beacon Wood and Slate Cut | Wooded ridges, trails, Mill Pond, quarry benches, and physical rocks and trees |

The District Map supports waypoints and safe arrivals at selected landmarks. Travel and ability changes preserve damage, actors, terrain edits, and spawned objects for the session.

Breakwater's detailed buildings use separate imported wall, frame, glazing, door, cornice and roof finishes. Each pane can break and be repaired independently. Solid window frames use compound colliders around the openings. Roof edging and equipment follow their supporting slab. Repeated opaque modules and sidewalk tiles are instanced. [Asset sources](../game/ASSET_SOURCES.md#breakwater-architecture-and-street-modules)

## Implementation changelog

- Added ten enterable buildings with physical furniture. Multistory buildings use switchback stairs. Individual door leaves, glass, facade bays, columns, beams, slabs, and rails share the existing collision, slicing, and reconstruction pipeline.
- Added support-linked bridge decks and split building floors. A severed column can release its beam, half of a slab, and the parts resting above it. Matter can restore clear structural roots in dependency order and consume their surviving fragments.
- Added compound vehicle colliders with differentiated mass and friction. Swept carrying works in Dismantle and Flight alongside the existing carry-capable modes. Fast physical contacts can fracture glass and knock down actors. Buoyancy, drag, splashes, and distinct glass impact audio respond to the same simulation.
- Populated connected neighborhoods with civilian and worker actors, and added hostile squads and training targets to Sandbox. Actors use independent skeletons, local movement and obstacle checks, close-range sparring, and a physics-driven capsule for knockdowns. Blast, fire, contact, and structural-failure reactions feed the actor system.
- Connected actor targeting to Telekinesis, Position Swap, Size, and Portals. Added actor state to Time's bounded session snapshots and healing to Matter. Dismantle, the main Fire, Air, Water, and Lightning attacks, Explosion, and Limitless can damage or move actors. Earth formations and projectiles participate through collision.
- Expanded Sandbox with a searchable catalog, favorites, size and rotation controls, group placement previews, and Motor Pool and Mixed Materials presets. NPC controls cover health, invulnerability, pursuit, hazard reactions, spawned population, and recovery.
- Spatially batched intact solid building blocks for rendering. Damage that changes geometry or materials returns the affected part to its own render mesh. Rapier sleeping, selective CCD, throttled far-actor movement, coarse deep-water surfaces, and a bounded fragment budget limit work while preserving authoritative session state.

## Verification

- `npm run build` passes TypeScript checking and the Vite production build.
- `npm run check:physics` covers the standalone roster, Hollow Purple carving, structural support, and reconstruction clearance.
- `npm run check:qa` covers both animation rigs, movement and camera collision, 500 m district geometry, grouped vehicle placement, door and stair access, a chair breaking shop glass, a Dismantle cut releasing a slab, persistent damage during travel, Matter repair, hostile contact, actor portal clearance and momentum, NPC freeze and rewind, and collider counts before and after reset.
- The headless fixture contained 746 sliceables and 208 movable objects. The final run averaged 11.4 ms across 180 Rapier and registry ticks and 12.8 ms across 12 ticks of slicing and collapse. This fixture uses a simplified ground collider and excludes rendering.
- The local browser smoke pass covered startup, the populated roster, hostile squad spawning, catalog favorites and group controls, and map travel to Market Square and Pilot Basin. In-game diagnostics sampled 506 draw calls at the Test Yard, 348 around Market Square, and 233 at Pilot Basin after batching. These are viewport samples from one machine.
- Photo Mode captures show [Market Square](../docs/media/market-square.jpg) and [Pilot Basin](../docs/media/pilot-basin.jpg).
- The waterfront pass adds [North Freight](../docs/media/north-freight.jpg) and a view of [the public pier](../docs/media/pilot-basin-waterfront.jpg).
- The public-space pass adds [Signal Park](../docs/media/signal-park.jpg) and [East Quay](../docs/media/east-quay.jpg) views.

## Remaining scope

Vehicles are physical sandbox objects. Driving, traffic AI, separately modeled automotive windows, and boats remain future work. Interior coverage is concentrated in the ten authored buildings and the original accessible sites. Actor knockdowns use a tumbling capsule with animated recovery. Articulated ragdolls, animal behaviors, and longer-range routing around sealed or blocked streets remain future work. World state lives in memory for the session. Save slots, local-area reset, and individual object editing beyond existing abilities and placement remain future work. Time retains a bounded history. The browser smoke pass sampled individual scenarios, with broader ability combinations and hardware profiles still to test.
