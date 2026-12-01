# Gameplay and controls

Use the [README](../../README.md#play) for movement, camera, interaction and session shortcuts. The Ability Library lists each mode's full inputs and settings. Equip from the library, use Tab for the six-slot quick wheel, or press Alt+1–6 to equip an assigned slot. Switching modes leaves the current world in place.

## Interface and accessibility

**Settings → Interface** offers Minimal, Standard, Detailed, Hidden and Developer. The equipped ability's full key list appears at the lower right and wraps onto more lines when needed. Labels adapt while charging, aiming, or rewinding. In Flight, **X** is shown as the air brake on the ground and in the air. Minimal drops the landmark cue and shows fewer resource bars. Detailed keeps more ability information visible. Hidden leaves essential warnings, defeat feedback and active placement controls available. Developer adds live rendering and physics diagnostics. Press **F** during play to toggle diagnostics.

Health appears during encounters or after damage. Energy and stamina appear as you spend them when limits are enabled. Enable **Show resource numbers** for exact values. **Settings → Accessibility** includes reduced camera and menu motion, reduced flashes, and high-contrast menus.

**Settings → Controls** lets you change the shared primary ability, interaction, and perspective keys. The tables below show the default keys. The Ability Library, first-use hints and contextual prompts use your selected bindings. You can disable first-use hints or play the controls guide from Settings. The Ability Library includes animated technique demonstrations, favorites and quick slot assignments. Select **Controls &amp; field notes** for additional detail.

## Playable abilities

LMB and RMB are the left and right mouse buttons. A mode may override the normal use of a shared key.

| Ability | Primary controls and techniques |
| --- | --- |
| Dismantle | RMB cycles Quick Slash, Cleave, Barrage, Spiderweb, and Omnidirectional Slash. Tap Q to cast the selected form. Hold Q for Focus, drag LMB to queue cuts, and use RMB to undo. Alt+X adjusts the Omnidirectional cut count. |
| Flight | Q toggles flight. Use Space/C for altitude, Shift to boost, and X to brake. Fast impacts can breach fragile or thin structures while spending momentum. |
| Super Speed | Shift sprints, Q toggles Accelerated Perception, Ctrl/C brakes, and Space jumps or wall-jumps. |
| Teleportation | Tap Q to blink or hold it to aim. Alt selects air targeting and Alt+wheel adjusts reach. Y links an aimed nearby passenger. Shift+Y unlinks. |
| Position Swap | Q targets a self-swap, X selects a remote pair, Z repeats a successful pair and RMB cancels. |
| Intangibility | Q phases or materializes, X chooses selective or full phase, and Space/Ctrl move vertically in full phase. |
| Telekinesis | Tap Q to lock or release. Hold Q to select multiple objects. LMB pushes or throws, RMB releases, wheel changes distance, and X enables orbit. Alt+X changes formation and Alt+RMB slams held bodies. |
| Fire Bending | LMB jabs or streams, RMB sweeps, hold Q for a wave, and X extinguishes. Alt+wheel selects Whip, Wall, Jets, Ring, or Breath. Hold Alt+LMB to sustain it. |
| Air Bending | LMB gusts or streams, hold RMB to shield, hold Q for a cyclone, X for an air hop. |
| Earth Bending | Q toggles construction. Hold RMB and aim to draw. X selects Path, Ramp, or Wall. Alt+wheel changes lift or height. Outside construction, RMB raises a wall. Hold Alt+Q to sculpt terrain. LMB shoots stone or raises a boulder. |
| Water Bending | Hold Q to draw water. LMB whips or jets, RMB casts a wave, and X freezes or thaws. Alt+wheel selects Arms, Ring, or Sphere. Hold Alt+LMB to control it. |
| Portals | LMB/RMB place either portal, Q switches mount mode, X closes the pair, and wheel/brackets adjust placement or aperture. |
| Size Manipulation | Q switches between self and object. LMB/RMB grow or shrink. Brackets or Alt+wheel step the scale, X restores baseline. |
| Lightning Manipulation | LMB casts a bolt or arc, RMB chains, hold Q for a sky strike, X for a pulse. |
| Explosion Manipulation | LMB bursts or charges, RMB directs a cone, Q places a charge, Alt+Q casts an airburst, X detonates. |
| Time Manipulation | Q stops or resumes time. LMB freezes or thaws one object or inactive actor. Hold RMB and scroll to scrub rewind. X cancels or thaws all, Alt+X rewinds your body, and Shift+X rewinds the aimed loose object. |
| Matter Manipulation | X/Shift+X cycles modes. Alt+wheel or brackets selects a technique. LMB applies it, Q uses an area technique or sustained field, and RMB cancels. |
| Limitless | Q or 1–3 selects Blue, Red, or Hollow Purple. Alt+wheel sets the selected technique's output. Hold LMB to charge and release to cast. Alt+LMB triggers radial Red, RMB cancels, and X toggles Infinity. |
| Shadow Clones | Q manifests one or more clones, LMB aims a manifest and RMB selects or sleeps a clone. N opens Consciousness Network, 1–6 selects, H inhabits, X exchanges, O observes, Z returns to the previous body. |

## Sandbox and settings

### Construction and physical interactions

Draw Earth paths from editable dry terrain or begin on an intact formation. Hold RMB, sweep the aim forward, and release to finish. Paths follow the ground and climb onto older paths they cross. Aim along a path's end to continue at its height. Stone can overlap at joins to connect sections. Alt+wheel raises the path or adjusts the ramp or wall height. Earth settings control segment size, drawing rate, turn smoothing and when a span needs a pier. The pieces draw volume from nearby terrain, support weight, and collapse if their supports fail. Matter can reassemble that stone until its source patch is reclaimed.

Contact Blink moves a linked passenger and any object held by hand alongside you. It keeps the linked body's relative pose and checks all incoming colliders. Compound vehicles and loose assemblies travel as single bodies. In Combat, NPC passengers must be allies. Nearby inactive clones can also be linked. Ordinary wheel movement controls camera distance outside an ability's aiming controls. Clone Inhabit and Exchange align each incoming capsule with the destination's floor and validate its own dimensions.

Matter's Ground Eruption raises one spike on LMB or a line of three on Q. In Structure → Fusion, select two touching, intact loose objects of the same material. They become one compound body. Apply Fusion to that body to recover the original moving parts. Repair a broken compound before separating it. In Reconstruction → Mend, aim at a close eligible actor or press Q to restore your current body.

Limitless keeps selected output separate from charge. Charging fills the selected output. Blue launches from the charging sphere and opens its pull field when it hits a solid surface or travels its full range. Hollow Purple can open a real bore through tracked anchored architecture and compound props. Protected boundaries and technical surfaces report why they stop the cast. Creative Flight destruction is adjustable under Flight settings. Combat impacts can injure the flyer.

These refined techniques use the single-player simulation and shared Combat rules. Network synchronization for them is outside the current release.

### Combat &amp; Encounters

Open **Pause → Sandbox → Combat &amp; Encounters**. **Rules** controls Creative, Combat, Cooperative and Chaos presets. The checkboxes and player stats can override the selected preset for the session. In Combat, health, stamina and shared supernatural energy appear in the HUD. B punches and chains into a short combo, K kicks, J guards briefly against a frontal blow, and L backsteps. A strong hit can knock an NPC down. Combat and Chaos enable lethal NPC damage. Matter recovery and Time rewind can restore defeated NPCs.

With immediate or delayed respawn, you return to a safe spawn in the existing world. Manual respawn uses Backspace. Elimination leaves you defeated until the encounter is restarted or abandoned, or the rules change. When an eligible clone succeeds the defeated body, it retains its own health and uses the network's existing energy. Switching abilities and inhabiting a body keep that same energy pool.

**Scenario Library** starts a duel, four-wave Survival, a larger boss encounter or a team fight around your current position. Set the opponent's health, energy, difficulty and technique. Dismantle opponents use a traveling cut that can damage the surroundings. Pause pauses the encounter. Restart replaces the encounter's actors and refills your resources. Abandon returns the prior rules and removes the encounter's actors. Both preserve physical changes to the surroundings.

**Director** spawns groups, assigns factions and behaviors, and edits, duplicates or removes individual NPCs. Fight rival squads yourself or create player allies and independent squads to watch them fight. Neutral actors are available for training or civilian setups. Stand on clear ground before placing a large group.

**Checkpoint** keeps one reusable in-session slot. It restores tracked objects, structural supports, terrain and vegetation, NPCs, clones, portals, resources and encounter state. Save and restore while solid and with empty hands. The slot retains its own terrain data after the short rewind journal expires. A world reset or rewind to an earlier point clears the slot. In-progress casts restart cleanly.

### Exploring Breakwater

Travel to Larch Terrace to enter its furnished apartments. Interact with the doors and use the exterior stairs for the upper floors. The balconies have working doors, load-bearing slabs and railings that fall if their slab loses support.

At North Freight, aim at a cargo door and press **E** to slide it along its guide. Clear people or loose objects from its path first. Cutting a loading gantry leg can bring the truss and hoist down into the yard. Pilot Basin's promenade leads past the station to the public pier.

At Signal Park, aim at the basketball and press **E** in a carry-capable mode to pick it up. Hold and release the left mouse button to throw it. The ball bounces on the court and can pass through the hoop. At East Quay, the crossing leads to a lookout deck over the channel. The rails fall with the deck if it loses a pier.

Time keeps a bounded history across ability switches. It records the controlled body, inactive bodies, NPCs, open portals, and object dimensions and mass. A portal on a rebuilt surface reattaches when Time restores that surface. Rewind skips moments while you are carrying an object by hand or phased into solid geometry. The Time HUD shows the history currently available.

New clone durability sets a clone's maximum health from 25 to 200 percent of 100 HP. A new body inherits the current body's health fraction. Each body keeps its own health when you inhabit it. Friendly fire controls damage from your attacks to connected bodies. Environmental impacts still affect them, and dormant bodies remain vulnerable. Use guard or patrol to assign a location, or investigate to have a body respond to disturbances.

Open **Sandbox Tools** from pause to place objects, change group layout, or spawn characters. **Clear Nearby Placed Objects** collects your placed objects and their fragments within reach of a 24 m cleanup area. Open **Map** directly from pause for waypoints and fast travel. **World** controls the environment. **Photo Mode** offers a composition grid and saves a clean image.

Graphics presets and effect options adjust render load. The settings menu also provides camera, sensitivity, sound, reduced effects and per-ability tuning. Browser preferences and the equipped character persist. World changes live for the session, including fast travel and ability changes. Reloading or confirming a reset starts a fresh world. NPC navigation is local, rewind covers a bounded window, and Breakwater's vehicles are physical props.
