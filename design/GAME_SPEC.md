# FIELD ZERO Game Specification

[Breakwater expansion notes](BREAKWATER_EXPANSION.md) describe the default district, interactions, actor simulation, and verification. [ROADMAP.md](ROADMAP.md) records the standalone ability sequence and follow-up plans.

Foundation II adds optional combat rules, character resources, factions, Dismantle opponents, encounters, Director controls and temporary checkpoints. [Implementation and verification](FOUNDATION_II.md)

The material below documents the original Windmere sandbox and the preserved ability mechanics. Windmere is available from the title screen as a compatibility map. Both maps use Operator and Surveyor, default to medium quality, and keep the current session when equipping a different ability. See the [gameplay guide](../docs/gameplay/GAMEPLAY.md) for the current 19-mode roster, including [distributed-consciousness Shadow Clones](future/SHADOW_CLONES.md), and use the in-game Ability Library for the full key bindings.

## Current Breakwater world

The district uses a 500 × 500 m terrain grid with continuous roads and trails. The original Test Yard, Transfer Hall, Load Tower, and East Quay connect to Market Square, Larch Terrace, North Freight, Pilot Basin, Beacon Wood, Mill Pond, and Slate Cut. Sandbox map arrivals preserve session state. Enterable buildings share the same convex slicing, support graph, and Matter lineage as loose furnishings and vehicles. The default population wanders locally, responds to hazards, and persists through travel during the session.

## 1. Core Foundation
- **Engine & Runtime**: Three.js (`^0.170.0`), Rapier Physics (`@dimforge/rapier3d-compat` `^0.14.0`), TypeScript, Vite (`^6.0.0`). Pure client-side execution inside `game/`.
- **Art Direction**: KayKit-first stylized fantasy characters, ruins, furniture, resource props, and forest foliage paired with Quaternius Stylized Nature & Medieval Village MegaKit PBR materials and Kenney particles, illuminated by warm directional sunlight (`0xffebc9`), cool sky fill, sculpted atmospheric mountain vistas, and animated valley water.

## 2. World & Landmarks
- **Footprint**: 400 × 400 m seamless valley (`terrain.ts`) using deterministic `getTerrainHeight(x, z)` shared identically by chunked vertex-colored/detail-textured meshes and Rapier `trimesh` static colliders.
- **Landmarks**:
  - **Suncrest Meadow** `(-85, 110)`: Wildflower hill overlooking the valley.
  - **Village** `(0, 0)`: Cobblestone plaza, destructible Well, enterable cottages, Golden Hearth Inn, Blacksmith Workshop, secondary cottages, market stalls and lantern posts. The Stone Watchtower has a solid shaft, a landing perch and a lookout deck.
  - **River, Bridge & Pond**: Animated water corridor (`y = 0.65`), North Cliff waterfall, walkable River Bridge `(68, 12)` with sliceable railings, Pond `(105, 95)`.
  - **Ancient Ruins** `(-115, -60)`: KayKit Dungeon columns, broken/arched walls, support-linked lintel, crates, and boulder.
  - **Open Spell Field** `(92, -72)`: Unobstructed slicing ground with pillars, resource stacks, crates, and adjacent pine grove.
  - **Whisperwood and North Ridge** `(-105, -135)` and `(-25, -145)`: Shaded glade, walkable ridge spur, stone lookout and crest landing space. The western return trail connects the ruins to Suncrest Meadow. The pond has an orchard and shore path.
- **Interaction tiers**: Building walls, roofs and the ruin lintel use support groups. Imported carts, furniture, rocks and nearby trees are sliceable. Bridge deck and approaches use fitted static colliders. The mountain rim, flowers, fern and mushroom swathes are scenic.

## 3. Destruction, Physics & Collision Consistency
- **Attribute-Preserving Visual Mesh Slicer (`meshSlicer.ts`, `physics.ts`)**:
  - Visual geometry (`VisualAssembly` / `VisualComponent[]`) and Rapier collision geometry (`ColliderDesc[]`) are kept separate yet synchronized under the exact same cutting plane.
  - Imported KayKit and Quaternius GLTF models are decomposed into connected components with template caching, preserving original triangles, UVs (`uv`, `uv1`), `COLOR_0` vertex colors, per-vertex normals, multi-primitive material groups, and shared textures across arbitrary recursive cuts.
  - Solid closed/cappable components generate material-specific interior cut caps (`CONCRETE_INTERIOR`, `WOOD_INTERIOR`, `METAL_INTERIOR`) using hole-aware 2D triangulation (`THREE.ShapeUtils.triangulateShape`) pooled per interior material so recursive cuts stay capped cleanly, while open alpha-tested foliage cards (`Leaves_Pine`) and transparent glass never receive bogus solid caps.
  - Fragment validation enforces minimum thickness (`0.022 m`), minimum volume (`0.001 m³`), and valid Rapier convex/compound colliders before committing entity replacement; failing cuts preserve the original entity intact.
  - Multi-part models (trees, furniture, stacks) use compound Rapier `convexHull` colliders (e.g. separating tree trunk from canopy so the player can walk under branches).
- **Support Graphs (`SupportNode`)**: Structural building walls, porch posts, well posts, and ruin columns track support dependencies; slicing a support runs BFS collapse to convert unsupported roofs/lintels into dynamic rigid bodies. Attached window/shutter GLTF trim (`attachDecorToEntity`) merges directly into parent wall assemblies so windows slice or remain attached accurately.
- **Budgets & Reset**: Active fragment (`160`) and dynamic body (`260`) budgets, inherited linear/angular velocity, fixed-timestep physics (`1/60s`), interpolation, and full world reset (`R`) restoring all imported visuals and physics state.

## 4. Player, Camera & Dismantle Presentation
- **Locomotion (`player.ts`, `character.ts`)**: Rapier `KinematicCharacterController` (`4.5 m/s` walk, `8.2 m/s` sprint, `5.3 m/s` jump, accel/decel, air control, coyote time, jump buffer, `47°` slope limit, `0.35m` autostep). The default unhooded Adventurer and alternate Mage use the same Rig_Medium clips and procedural Flight and casting poses.
- **Perspectives (`V` toggle)**: Third-person default (`3.5m` default distance, `2.2–6.8m` zoom and obstruction checks) and first-person selected-outfit forearm, with Focus fingertip highlight and slash-aligned release.
- **Dismantle Input & Presentation (`casting.ts`, `effects.ts`, `audio.ts`, `hud.ts`)**:
  - **Quick Slash (`Tap Q` < 180ms)**: `25m` range, `165 m/s`, `8` energy, `600ms` cooldown.
  - **Focus Mode (`Hold Q` ≥ 180ms)**: Keeps the same aim and perspective. The virtual cursor draws up to five strokes in a 5-second real-time window at 5% physics speed. The preview reads the projected stroke against the same geometry query as the traveling slash. Right-click undoes, and releasing Q or reaching the timer commits. Existing range (35 m), costs (10 + 8 per cut) and cooldown (4 s) apply.
  - **Traveling Slash & Impacts**: The ivory and crimson crescent follows the simulation's travel distance. Seams trace actual cut segments. Bounded wood splinters, stone chips, and metal sparks accompany directional dust and spatial material audio.

## Front end

The live valley frames the title and archive. The catalog contains 18 playable entries and three future previews. The character screen shares the game renderer for live rotating and zoomable previews. Character and playable ability selections persist with the existing settings.

## 5. Rendering & Quality Presets
- **Presets (`Low` / `Medium` / `High`)**: High uses full render scale with device pixel ratio capped at 2 (`pixelRatioCap = 2.0`, `renderScale = 1.0`, `4x MSAA` WebGL2 `EffectComposer`, `2048` shadow map, `70m` shadow distance, `100%` grass/flowers). Configurable render scale, FOV, sensitivity, camera distance, volume, mute, and reduced effects persist in `localStorage`.

## 6. Standalone Flight

- Select Flight in the ability gallery. Entry and valley reset start grounded. **Q** toggles flight. **W / S** follow the camera pitch in either perspective and **A / D** strafe level, with the arrow keys as equivalents. **Space** rises and **Ctrl / C** descends, taking priority over camera pitch. **Shift** boosts, **X** brakes, and **V** switches perspective. Released movement input settles into hover.
- Cruise reaches 18 m/s horizontally and 15 m/s vertically. Boost reaches 55 and 35 m/s respectively. Flight uses normal world time and has no resource cost. The valley rim and 120 m local altitude limit ease outward movement to a stop.
- The upright capsule sweeps to the earliest contact before each Rapier step in Flight mode, then checks the remaining path against the updated colliders. Ordinary contact slides along fixed surfaces and pushes loose bodies at the contact point.
- Impact energy uses relative normal velocity and reduced mass. Material, thickness, anchoring and prior damage at the contact patch determine whether an impact pushes, chips or breaches. A breach removes a beveled section through the contacted piece, keeps the surrounding hulls in place, and transfers momentum into irregular fragments. Severed load paths can release dependent structures through the existing support graph. Imported exteriors and recursive Dismantle cutting use the same mesh pipeline.
- Collision-start events let fast debris damage other sliceable objects in Flight mode within the existing body and fragment budgets. Intentional descent onto a solid surface lands. Hard downward impacts kick loose nearby props and raise dust above solid terrain.
- The mage blends through takeoff, hover, banking, boost, braking, and landing poses. Speed changes camera distance, FOV and wind audio. Gusts form short pressure fronts and curved wake ribbons. Reduced effects suppress the flight shake, pressure distortion, wake, and FOV kick.
- The mountain foothills meet the valley rim and continue into distant fog for aerial views. The playable footprint and terrain colliders remain 400 × 400 m.
- The Flight HUD shows phase, speed, local terrain clearance, and a boundary cue. Pause freezes the simulation, clears held input and flight feedback, and resumes the current mode. Returning to the gallery restores the valley and discards flight state.

## 7. Standalone Super Speed & Physical Interaction (V0.6)

- Select **Super Speed** in the Ability Archive. **Q** toggles **Accelerated Perception** independently of sprint (`3%` default world speed, configurable `1%–50%` with `0.15s` enter and `0.22s` exit blends and an optional duration limit). **Shift** uses the configured Max Sprint Speed (`60 m/s` by default) in both perception states. The default walking speed is `4.5 m/s` in normal time and `6.0 m/s` during perception. Super Speed includes responsive acceleration, **Ctrl / C** hard braking (`180 m/s²`), momentum-preserving jumps, **wall running** along steep surfaces above speed thresholds, and **semantic water running** across Windmere River and pond. Water running starts at `15 m/s`, sustains at `10 m/s`, excludes elevated bridge surfaces, and resumes gravity when the run ends.
- **Decoupled Time Architecture (Option A)**: Fixed `1/60s` real-time loop runs player motion, camera, audio, real-time VFX, and kinematic carried-object collision directly, while the Rapier world advances with `world.timestep = (1/60) * worldScale` (`>= 0.00015s`). Real-time player impulses and fast impact collisions reuse `resolveImpact` (`impact.ts` + `impactFracture.ts` + `physics.ts`) while keeping world debris, falling objects, weather, and filtered world ambience slowed to `worldScale`.
- **Shared Physical Interaction**: Press **E** to grab valid nearby physics entities (crates, barrels, falling debris/blocks within reach, chest LOS, `<= 5.2` mass, `<= 1.65 m` extent) — catching falling objects mid-air zeroes pre-catch fall velocity. While holding, swept capsule/convex collision blocks carrying wide props through narrow doorways until rotated (**Z / X** yaw or **Alt + Mouse** yaw/pitch). **E** places onto valid surfaces using a live placement ghost; **RMB** drops cleanly; **LMB** charges and releases canonical world-frame throws (`<= 38 m/s`, continuous collision detection) with zero `1/s` velocity amplification when leaving accelerated perception.
- **Pure Velocity Visual Identity**: Default VFX emphasize air streak ribbons, dynamic FOV/pullback, speed threshold shock rings, foot dust, semantic water ripples/spray, and cool silver-cyan perception color grading (selectable **Afterimages**, **Lightning**, or **Minimal** styles plus independent VFX intensity / extended-reach settings persist in `localStorage`).

## 8. Standalone Teleportation: Spatial Fold (V0.7)

- Select **Teleportation** in the Ability Archive. **Tap `Q`** (< 120 ms monotonic real time) performs an instant quick blink to the screen-center destination; **Hold `Q`** enters live precision aim without time slowdown or input locking, displaying the resolved landing ring, vertical player silhouette, carried-item outline, surface/ledge/air status, and distance from the player's capsule center. **Right-click** or **Esc** cancels active aim (consuming the pending release without dropping carried objects). **`G`** triggers an optional single-press instant blink.
- **Targeting & Physics Safety (`relocation.ts`)**: Reusable `RelocationService` separates intention, geometric resolution, and atomic commit. Validates world bounds, non-water floor clearance, player-eye line of sight (blocking camera-only corner peeks while allowing open-window sightline arrivals), 5-point footprint stability, bounded ledge assist (`<= 1.5 m` up, `<= 0.64 m` inward), full capsule clearance, and atomic revalidation on commit.
- **Air Blink & Momentum**: Holding **`Alt`** switches to explicit 3D airborne targeting (`20 m` default, adjusted in `2 m` increments via scroll wheel or `[` / `]`), immediately resuming gravity upon arrival. Default **Stabilized** arrival zeroes incoming velocity; optional **Preserve Velocity** setting retains incoming world-space velocity while projecting out inward surface contact. Adjustable real-time cooldown (`0.30 s` default, `0–3 s`) starts only on successful relocation.
- **Carry & World Integration**: Shares `PhysicalCarrySystem` (`E` grab/place, `LMB` throw, `RMB` drop, `Z / X` rotate). Valid destinations atomically relocate both the player and held object (`teleportWithPlayer`) after verifying full collider clearance at the destination; blocked item clearance rejects the entire transaction cleanly. Open windows on Hero Cottage 1 and the Golden Hearth Inn upper floor/balcony, a mid-shaft Watchtower perch, and stepped Spell Field platforms provide authentic traversal opportunities.
- **Spatial Fold Identity (`teleportEffects.ts`, `audio.ts`)**: Ivory-pearl and restrained indigo-violet departure silhouette echo (`75 ms` pooled pose capture), contracting/expanding fold rings, localized distortion lenses, pooled spatial motes (`<= 350 ms`), peripheral radial transition vignette, and voice-capped origin/arrival spatial audio. Supports reduced motion, reduced flashes, minimal preview, and intensity settings persisted in `localStorage`.

## 9. Standalone Position Swapping: Spatial Exchange (V0.8)

- Select **Position Swap** in the Ability Archive. **Tap `Q`** (< 120 ms) performs an instant **Self Exchange** with the aimed visible dynamic entity (`80 m` default range, `120 m` pair span and `0.20 s` cooldown); **Hold `Q`** enters non-blocking precision preview showing your silhouette at the target slot and the target's outline at your slot, committing on release. **Press `X`** to lock **Target A** (tracked via a persistent diamond beacon while sightline holds), aim at **Target B**, and press **`X`** for a **Remote Exchange**; pressing **`X`** on locked A deselects it, and **`Z`** repeats the last valid remote pair when clear. **Right-click** or **`Esc`** cancels active preview or clears locked A before dropping carried objects.
- **Targeting & Eligibility (`swapValidation.ts`)**: Requires a distinct dynamic rigid body (crates, barrels, furniture props, boulders/loose stones, detached timber/stone/metal destruction fragments, spawned blocks), player-eye line of sight (blocking camera-only wall peeks; `0.5 s` lock grace), no intact fixed support anchors or joint constraints, and optional bounded small-object aim assist (Standard / Narrow / Off).
- **Atomic Prospective Validation & Alignment**: Extracts every collider shape per participating body (including compound shapes and held carried objects), computes destination poses simultaneously (`Supported` participants align lowest world shape vertex `d_min` + small skin onto destination floor/support slot; `Air` participants align body centers; optional **Strict Center** mode disables alignment without silent fallback), checks world bounds, water safety, player 5-point footprint stability, full environment clearance excluding departing bodies, and explicit `Shape.intersectsShape` pair clearance between incoming A (plus held item) and incoming B. Rejected exchanges never partially move entities or destroy obstacles, and atomic commits include rollback guards on unexpected failure.
- **Momentum, Identity & World Play**: Preserves exact entity IDs, visual assemblies, colliders, materials, orientations, and player camera yaw/pitch. Configurable momentum mode supports **Keep Own** (default, stripping inward support-normal velocity on grounded arrival), **Exchange Linear** (capped at `50 m/s`, retaining own angular velocity), and **Stabilize Both**. Shares `PhysicalCarrySystem` (`Alt + Mouse` and `[` / `]` rotate held objects so `X` and `Z` remain dedicated), runs with physics `secondaryImpacts = true` so high swaps trigger genuine gravity drops and `resolveImpact` fracture/collapse, and adds authentic elevated/bridge/ruin props across Windmere.
- **Spatial Exchange Identity (`swapEffects.ts`, `audio.ts`)**: Warm ivory/champagne and muted teal twin-locus exchange rings, pinch-expand lenses, pooled directional spatial motes, short ghost departure echoes, keyframed hand/arm snap/clap anticipation, dry double-transient clap/snap + stereo endpoint audio, and colorblind-safe reticle/beacon/instrument HUD states persisted in `localStorage`.

## 10. Standalone Intangibility (V0.9)

- **Spectral Phase** is the playable archive entry. **Q** phases or materializes. **X** changes between Selective and Full. Selective moves through obstacles while using terrain and tagged walkable supports. Full permits three-axis movement, including beneath terrain, with **Space** to rise and **Ctrl** to descend. Default speed is 9 m/s, sprint 18 m/s and depth limit 35 m below the surface.
- **Unrestricted** permits the explicit Embedded state. **Safe** rejects obstructed materialization. **Ejection** searches for a bounded clear exit (default radius 4 m). Q can escape an embedded state and R restores the world. Switching away checks that the player and held item can safely return to solid play.
- **E** grabs or places, brackets rotate, LMB charges and throws, and RMB drops. The phase-carry option changes the held collider’s contact participation with the player. Releasing into blocking geometry is checked. **P** opens pause settings and **G** returns to the archive.
- Spectral vision uses local cutaways and a surface reference underground. The heightfield-style terrain surface now includes a short authored ridge cave. The controller, queries and presentation are in `spectralPhase.ts`, `phaseGeometry.ts` and `spectralEffects.ts`.

## 11. Scope and limitations

- The playable world has one valley, two cosmetic characters, 18 standalone ability modes and a client-side settings save. Three catalog entries are previews.
- The pause menu includes day/night and weather controls, a map, spawn presets and photo mode. There are no NPCs, health or combat systems, combined ability play or persistent world saves. Reset rebuilds the valley and respawns the player.
- Fitted world colliders simplify some imported visuals. Decorative surfaces and foliage have limited or no collision.

## V0.20.1 — Matter Manipulation

Matter Manipulation expands the existing Matter slot. X cycles modes, Shift+X reverses the cycle, and the bracket keys select a technique. LMB applies the technique and Q controls area effects. RMB cancels active Matter work.

- **Disassembly** scores, fractures, or disintegrates matter. Hold the input to continue. Q works across a local area. Breaking load-bearing pieces updates the support graph and frees the supported rigid bodies.
- **Reconstruction** restores roots, structural links, or terrain. Shift+Q repairs the valley in batches. Relocate selects the record of a destroyed loose object, then rebuilds it at a clear destination with the same root ID. Preview holds release to commit in Object and Terrain.
- **Reshaping** forms collision-backed stone walls, spikes, pillars, platforms, and ramps from nearby ground. Live formations and their fragments keep the source patch committed. Restore the patch after clearing the formation to reclaim the source. Trench and Flatten edit the heightfield. Supported loose objects change form with their volume and mass preserved.
- **Wave** sends Ruin, Restore, or Spikes forward over time. Traveling Spikes deform the heightfield. **Structure** adjusts existing impact resistance or returns it to baseline. **Field** establishes Dissolve, Rebuild, or Brace until canceled or the mode is left.
- The pause gallery offers **Use in current valley** for leaving or entering Matter. A direct Matter-to-Time switch through this option carries the recent rewind window. Active casts and temporary field reinforcement end when leaving Matter.
- Terrain uses the valley heightfield for trenches, smoothing, and traveling spikes. Protected foundations retain their existing ground rules. Ice reconstruction and biological interactions are outside this milestone.

## V0.21 — Limitless

- **Q** or **1–3** selects Blue, Red, or Hollow Purple. Tap or hold **LMB** and release to cast. **X** toggles Infinity. **RMB** cancels aim or ends an active Blue field. **E** handles carrying, and **T** spawns a falling block.
- Blue converges loose bodies and stresses nearby structures. Hold **Alt** to steer a live field, and scroll while aiming to change its placement distance. Red taps fire a directed pulse, holds launch a swept orb, and **Alt+LMB** fires a radial burst. Click while the orb is traveling to airburst it.
- Purple cuts supported geometry along its flight path and lowers editable terrain into a surface trench. Carved bodies and terrain edits use the existing lineage and history systems. Use the pause gallery’s **Use in current valley** to transfer the changed valley to Matter or Time.
- Infinity reduces inward relative motion around the player capsule. Loose props retain sideways motion, held props are exempt, and fixed surfaces keep ordinary collision. Limitless settings include technique tuning, a preset, and presentation controls.
