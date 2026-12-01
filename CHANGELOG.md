# Changelog

## Unreleased supernatural ability refinement

- Earth Construction draws physical paths, ramps and walls while RMB is held. New strokes can build from existing formations, and Matter can restore broken sections with their original supports.
- Grounded clone Exchange and Inhabit use the incoming body's capsule and align its feet with the floor.
- Contact Blink can take a linked prop, vehicle or permitted actor along with the player. Position Swap accepts larger movable bodies with clearance on both ends.
- Limitless exposes per-technique percentage output, uses the charged sphere's origin when firing, and can breach tracked anchored architecture with Hollow Purple.
- Expanded Fire, Water, Dismantle, Telekinesis, Matter and Time. Updated sprint and perception feedback, flight breakthrough, and the visual effects for Spectral Phase, Air, Lightning and Explosion.

## Unreleased Foundation II

- Added optional combat rules, body stamina, shared clone-network energy, damage and defeat, and respawn without a world reset.
- Added punch combos, kicks, directional guard, backsteps, faction fights, and NPC Dismantle through the existing physical slicing system.
- Added four configurable scenarios, Director controls, and a temporary checkpoint backed by Time restoration.
- Fixed cross-actor hit identity for Fire, Water and Hollow Purple. Sleeping bodies and corpses skip redundant pose work.

## Unreleased stabilization and Breakwater streets

- Added a physical half court at Signal Park and a collapsible lookout deck at East Quay, with pedestrian approaches and landmark arrivals.
- Tightened rendering bounds for intact building batches and skipped empty batches. Recorded hardware frame pacing at four Breakwater landmarks.
- Indexed movable bodies and counted fragments at registration and removal. Physics stepping, interpolation, buoyancy and portal traversal avoid repeated scans of fixed structures.
- Authored North Freight and Pilot Basin approaches with imported industrial walls, independently glazed clerestories, working cargo doors, a collapsible loading gantry, and a pedestrian route to the public pier.
- Landmark arrival uses nearby walkable surfaces such as raised aprons. Linked Matter repair can stage missing supports when their fallen dependents block reconstruction.
- Extended the imported façades, separate window panes and collision-backed sidewalks to Larch Terrace. Four enterable apartment buildings share a garden and crossings, with furnished interiors and support-linked balconies.
- Rewind restores linked portals, rebuilds surface mounts after host destruction, and restores resized meshes, colliders and mass. Shared portal hosts retain collision filtering until both apertures close.
- Portal collision checks defer detailed collider work until a prop approaches or crosses an aperture. Size respects each collider's authored density and keeps shared prop geometry isolated.
- Unified NPC and connected-body targeting, including body 0 after Inhabit. Telekinesis, Position Swap, Size, Time, Matter and combat use the shared actor registry.
- Recorded bounded rewind history across abilities, including clone membership, active control, health, dormancy, scale and selective freeze.
- Routed debris damage through Rapier contact starts and added shared local navigation, clone durability, crouched dormancy and disturbance-driven investigation.
- Built a destructible Market Square with imported storefronts, glazing, doors, cornices, sidewalks, crossings and furnished public spaces.
- Made linked Matter repairs stage clear original shapes together when their fallen parts obstruct each other's original positions.
- Added local cleanup for Sandbox placements and their fragments. The cleanup can be rewound.

## Unreleased repository preparation

- Verified the 19-mode roster, including distributed-consciousness Shadow Clones.
- Fixed ability glyph URLs for static deployment under a repository subpath.
- Tied clone marker removal and material disposal to the clone lifecycle.
- Consolidated raw assets and archived verified unused copies. Updated runtime credits, project documentation, CI and opt-in Pages deployment.
- Created compact source and full runtime review archives.

## Existing milestones

- **Initial supernatural physics prototype.** Dismantle gained traveling cuts, an aimed Focus mode, convex fragments and structural collapse.
- **V0.5 through V0.9 milestone labels.** Flight, Windmere Valley, Super Speed, Teleportation, Position Swap and Spectral Phase added traversal, player presentation and physical carry improvements.
- **V0.10 through V0.21 milestone labels.** Added Telekinesis, the elemental powers, Portals, Size, Lightning, Explosion, Time, Matter and Limitless. Matter evolved from restoration into direct manipulation.
- **FIELD ZERO revitalization.** Breakwater District, Operator and Surveyor, retargeted animation, a redesigned Ability Library with animated previews, and the six-slot quick wheel replaced the earlier front-end presentation.
- **Breakwater expansion.** Expanded neighborhoods, modular interiors, vehicles with compound colliders, movable furniture, impact-fractured glass, actor interactions, local NPC navigation, landmark travel and a larger sandbox catalog.
- **Shadow Clones.** Added independent physical clone bodies, manifestation, identity transfer, position exchange, remote observation, commands and the Consciousness Network UI.

The package baseline is `0.1.0` and private. The V0.x labels above come from design milestones. Use SemVer package versions for future approved public prereleases and releases. The repository prep pass leaves the existing package version in place.
