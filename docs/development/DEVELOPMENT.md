# Development guide

Use Node.js 22+ and the npm lockfile. From `game/`:

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependency graph |
| `npm run dev` | Start Vite with live updates |
| `npm run typecheck` | Check the strict TypeScript configuration |
| `npm run build` | Typecheck and build static files into `dist/` |
| `npm run preview` | Serve a local production build |
| `npm run check:physics` | Verify the roster, Hollow Purple, support collapse, and reconstruction clearance |
| `npm run check:qa` | Verify authored rigs, Breakwater interactions, actor identity, factions, Survival, checkpoints and reset in the headless fixture |

Use the browser console and Network panel for startup or asset problems. In-game F shows simulation and rendering counters. Record the district, graphics preset, active power and inputs when diagnosing a regression. The tests use fixture meshes and Rapier without browser rendering. Use a browser smoke check for asset loading, pointer capture and visual changes.

## Common changes

- **Physical entity.** Author the placement in the world builder or sandbox catalog. Use `PhysicsRegistry.spawnSliceable` for convex props, or the existing assembly path for imported meshes and compound shapes. Bind semantic materials and support metadata where applicable. Confirm that reset, spatial targeting, carry, fragments and Matter remain consistent.
- **Ability.** Follow the current roadmap. Add or reuse a controller with explicit input and switch/reset cleanup. Update `ActiveAbility`, catalog and persisted settings validation, then wire input, frame updates, lifecycle and HUD in `main.ts`. Use the current physics, actors and target interfaces.
- **Ability preview.** Register the drawing spec in `abilityPreviews.ts` with `registerAbilityPreview`. Update technique and control cards in `abilityMeta.ts` and add the icon and attribution if needed. Verify the library, title and wheel under a subpath.
- **Characters and actors.** Trace `characterMotion.ts` retargeting, `character.ts` mixer ownership, `player.ts` collision and both `npcSystem.ts` and `shadowClones.ts`. Use per-actor skeletons and preserve shared asset ownership. Check hit, scale, relocation, camera, Time and reset paths touched by the change.
- **Assets.** Keep raw packs local, record the exact archive edition and license before importing, copy the smallest required set with glTF dependency files, preserve filename case, and update the [asset inventory](../../game/ASSET_SOURCES.md). Verify each affected map and deployment URL.

See [architecture](../architecture/ARCHITECTURE.md) for the full module map and [deployment](DEPLOYMENT.md) for static hosting.

The local review archives use Python 3.10+. Run `python tools/pack_review.py --source-only` from the repository root to refresh the compact ZIP. The default builds both ZIPs. The packer verifies every archived member against its manifest.
