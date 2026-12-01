# FIELD ZERO development instructions

FIELD ZERO is an open-ended supernatural physics sandbox. Keep changes scoped to the current milestone and preserve the playable game.

- Active game code lives exclusively in `game/`. Use checked-in source and runtime behavior to establish current functionality. Start with [the game specification](design/GAME_SPEC.md), [roadmap](design/ROADMAP.md), and [architecture map](docs/architecture/ARCHITECTURE.md) for design intent and entry points.
- `game/src/main.ts` wires the render loop, player, world, input and abilities. `physics.ts` owns registered rigid bodies, `slicer.ts` and `meshSlicer.ts` produce actual convex cut geometry, and `lineage.ts` tracks fragments and restoration. Keep physical slicing and rigid-body support collapse authoritative.
- Preserve world state on ability switching and landmark travel. Keep geometry, colliders, support topology and lineage consistent on mutation and reset. Respect controller cleanup, object identity, terrain clearance and gameplay clocks.
- Keep downloaded packs in the ignored `asset_library/`. Copy only used assets to `game/public/assets/`, preserve glTF dependencies and exact filename case, and update [asset provenance](game/ASSET_SOURCES.md) and distribution notices. Keep historical material under ignored `archive/`.
- Use existing modules and patterns where practical. Read targeted code paths before opening large files. Avoid speculative migrations, unrelated tuning and duplicative tests. Retain bounded simulation budgets and avoid unnecessary GPU allocations or work in per-frame loops.
- Use Node.js 22+ and npm. From `game/`, use `npm ci`, `npm run dev`, `npm run typecheck`, and `npm run build`. Run the build with zero TypeScript errors at meaningful milestones and before completion. Add a focused behavior check. Use `npm run check:physics` or `npm run check:qa` where relevant. `node_modules/` and `dist/` are generated.
- Follow the standalone ability order in the design roadmap. Record changed behavior in the relevant gameplay, design or developer document. Keep handoffs concise and identify any verification gaps.
- Inspect Git status before editing, preserve existing changes and history, and keep private data and local artifacts out of Git. Publishing, pushing and enabling public deployment require owner authorization.
