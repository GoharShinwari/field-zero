# FIELD ZERO

FIELD ZERO is a desktop-browser supernatural physics sandbox. Explore Breakwater District, try a power on the objects around you, and switch abilities while the world keeps the consequences of your earlier actions.

![The East Quay lookout in FIELD ZERO](docs/media/east-quay.jpg)

## Play

Breakwater connects a test yard, furnished city blocks, residential streets, freight sheds, a waterfront and woodland trails. Explore Market Square's breakable storefronts and rooftop access, throw a basketball at Signal Park, or walk out over the channel at East Quay. Cuts produce physical fragments, and losing a support can bring down the parts it carries. Equip Time to rewind recent play across ability changes, or use Matter to rebuild tracked objects.

The Ability Library has **19 playable abilities** with control cards and animated previews. Assign up to six abilities to the quick wheel or equip a mode directly. The equipped ability's keycaps stay visible during play and update as you aim, charge, or use another action. Shadow Clones lets you manifest and inhabit other physical bodies. Those bodies can be targeted by powers and restored through Time or Matter. Ten Shadows and Shadow Monarch are planned.

Choose Operator or Surveyor, switch between first- and third-person views, and interact with civilians, workers and sandbox sparring actors. The pause menu offers a district map, landmark travel, object and actor spawning, and Photo Mode. The title screen also links to Windmere Valley, the original compatibility map.

Open **Pause → Sandbox Tools → Combat &amp; Encounters** to try a duel, survival run, boss encounter or team battle. The same menu contains Director tools, an in-session checkpoint and custom combat rules. Creative is the default.

[Ability Library screenshot](docs/media/ability-library.jpg) · [Market Square screenshot](docs/media/market-square.jpg) · [Controls and full ability roster](docs/gameplay/GAMEPLAY.md)

## Run locally

Use Node.js 22 or newer with npm, and a desktop browser with WebGL2 and a keyboard and mouse. If pointer lock is unavailable, choose **Use middle-drag look** on the capture screen. In PowerShell, use `npm.cmd` in place of `npm` if script execution policy blocks the npm shim.

```sh
cd game
npm ci
npm run dev
```

Open the local URL printed by Vite. To typecheck, build and preview the static output:

```sh
npm run build
npm run preview
```

| Action | Control |
| --- | --- |
| Move, sprint, jump | WASD or arrows, Shift, Space |
| Look, adjust camera distance, change perspective | Mouse, wheel, V |
| Switch abilities | Tab for the wheel or Alt+1–6 for an assigned slot |
| Interact with doors and carryable objects | E |
| Throw a carried object or drop it | Hold and release left click, or use right click to drop in carry-capable modes |
| Punch, kick, guard, backstep | B, K, J, L |
| Pause, spawn a test block, request reset | Esc, T, R |
| Diagnostics, mute | F, M |

## Development

FIELD ZERO uses TypeScript, Three.js, Rapier, Web Audio and Vite. The sandbox runs client-side. Preferences persist in the browser. World changes and actors live for the current session. Vehicles are movable physics props. NPC routing is local, rewind is bounded, and performance varies with graphics settings and simulation load.

| Path | Contents |
| --- | --- |
| `game/src/` | Gameplay, world, rendering, input, and UI |
| `game/public/assets/` | Runtime models, textures, audio, icons, and credits |
| `game/tests/` | Physics and Breakwater regression checks |
| `design/` | Current design, completed milestones, and future ability specifications |
| `docs/` | [Architecture](docs/architecture/ARCHITECTURE.md), [developer guide](docs/development/DEVELOPMENT.md), [deployment](docs/development/DEPLOYMENT.md), and media |
| `tools/` | Review packaging |

See the [roadmap](ROADMAP.md), [changelog](CHANGELOG.md), and [contribution guide](CONTRIBUTING.md).

## Credits and licensing

[Third-party notices](THIRD_PARTY_NOTICES.md) identify the licenses for runtime art, audio and libraries. The project owner has yet to select a license for original FIELD ZERO code and project content. See [publication decisions](docs/development/PUBLICATION.md) before public distribution.
