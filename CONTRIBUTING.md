# Contributing to FIELD ZERO

Read [AGENTS.md](AGENTS.md) and the [roadmap](design/ROADMAP.md) before choosing a change. Keep changes scoped to the current milestone. Preserve the existing game and record any change to player-facing controls or behavior in the relevant guide.

From `game/`, run `npm ci` and `npm run build`. Run the focused check for the systems you touched. `npm run check:physics` exercises the physics core. `npm run check:qa` tests the Breakwater fixture and actors. For input, visuals or asset changes, verify the affected path in a desktop browser.

A bug report should identify the map, location, active ability, browser and build, with clear steps and an expected result. For an asset contribution, include the exact source edition, license, original filename and transformation. Keep original downloaded packs outside version control.

Review local changes with `git status --short` and `git diff --check`. Review the staged snapshot with `git diff --cached --check` before committing. The repository ignore rules reserve raw packs, archived work, review ZIPs and generated builds for local use.

See the [development guide](docs/development/DEVELOPMENT.md) for implementation entry points and the [publication notes](docs/development/PUBLICATION.md) for licensing decisions.
