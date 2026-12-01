# Architecture

`game/index.html` loads [main.ts](../../game/src/main.ts). Its `bootstrap` initializes rendering, physics, the selected map, actors, and player controls.

## Runtime flow

```text
keyboard, mouse and HUD → main.ts → player or ability controller
                              ↓
                Rapier, actors, terrain and lineage
                              ↓
                  mesh sync, VFX and audio → view
```

The animation frame processes real and environment time. Ability state can pause or scale the simulation. The physics registry advances Rapier in bounded fixed steps, updates support and collision state, and interpolates transforms for rendering. Registration and removal maintain the movable-body set and fragment count used by the fixed step, interpolation, buoyancy and portals. The frame selects camera and portal views, updates effects and HUD state, and renders through the scene composer.

| Area | Entry points and ownership |
| --- | --- |
| Physics and geometry | `physics.ts` owns `PhysicsRegistry`, body/collider handles, `SliceableEntity`, cut registration, collision queries, and support dependencies. `slicer.ts` clips convex polyhedra and `meshSlicer.ts` maintains render assemblies and caps. `impact.ts` and `impactFracture.ts` handle physical contacts and secondary fracture. |
| Materials and lineage | `materials.ts` provides render and physical material semantics. `materialState.ts` tracks mutable states such as wetness and burn, and `lineage.ts` records root, generation, ancestry and restoration data. |
| World and rendering | `arena.ts` selects Breakwater or Windmere. `districtArchitecture.ts` shares imported façade, window and sidewalk modules. `marketSquare.ts`, `larchTerrace.ts`, `workingWaterfront.ts` and `publicSpaces.ts` place streets, yards and public spaces. `districtExpansion.ts` assigns building members to support nodes and moves clearance-checked doors. `districtBlockRendering.ts` batches intact solid parts, including repeated imported frames. `terrain.ts` builds and edits visual chunks with colliders. `valleyWater.ts`, `waterFlow.ts` and `waterNoise.ts` supply surfaces, motion and water effects. |
| Player and actors | `player.ts` owns the controlled capsule and camera. `actorInteractions.ts` routes raycast, collider and radius targeting through namespaced physical body keys. `npcSystem.ts` and `shadowClones.ts` own specialized behavior and physics. `actorNavigation.ts` shares local steering queries. `character.ts` and `characterMotion.ts` provide per-character skeletons, mixers and retargeting. |
| Combat and encounters | `combatRules.ts` owns stat limits, faction relationships, session resources and technique validation. `actorInteractions.ts` routes damage with source and faction data. Dismantle queues the same swept geometry job for player and AI casts. `scenarios.ts` tracks encounter actors and wave state. |
| Abilities | `casting.ts` drives the shared Dismantle queue. `contactRelocation.ts` validates Blink passengers against the same destination used by `relocation.ts` for the player and held object. `swapValidation.ts` validates the two ends of a swap. `earthBending.ts` registers construction geometry, support links and its material source. `portals.ts` and `portalMath.ts` manage apertures, rendering and transit. |
| Time and Matter | `timeManipulation.ts` samples session history from elapsed Rapier time. Local Rewind checks current clearance and matches a controlled body key or an object's geometry generation. Global Rewind stages geometry, restores actors, and rebinds portal mounts. `matterReconstruction.ts` stages linked structural repairs before consuming descendants. `matterFusion.ts` holds original lineage roots while their colliders are combined into one physical body. |
| Interface and input | `main.ts` routes input and lifecycle. `controlBindings.ts` maps shared keys to their actions. `hud.ts` adapts the on-screen keycaps from `abilityHudControls.ts` and uses `playFeedback.ts` for short notices. `foundationUi.ts` presents combat resources and encounter outcomes. `menuMarkup.ts`, `worldToolsUi.ts`, `abilityLoadout.ts`, `abilityMeta.ts` and `abilityPreviews.ts` supply the menus. `config.ts` parses preferences and catalogs the roster. |
| Sound and VFX | `audio.ts` handles Web Audio, procedural ability sounds and decoded ambience. `effects.ts`, `presentation.ts` and per-ability effect modules consume simulation and presentation cues. |
| Asset loading | `assetLoader.ts` maps model IDs to relative runtime URLs, configures textures, and loads and retargets shared rigs. `GLTFLoader` follows embedded and relative dependencies. Storage comes from `game/public/assets/`. |

World state lives in the current page session. Ability or landmark changes operate on the same world. Map changes and reloads bootstrap a fresh session. Settings, selected mode, character and loadout use local storage.
