# Static hosting and GitHub Pages

FIELD ZERO builds to `game/dist/` with Vite's base set to `/field-zero/`. Upload the entire output directory and serve it at that path with a trailing slash. The compatibility map is selected with `?map=windmere`. The game needs no server-side routes or environment secrets.

## Deploy with GitHub Actions

1. In the repository's **Settings → Pages**, set the source to **GitHub Actions**. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Push to `main` or run **Deploy to GitHub Pages** from the Actions tab with `main` selected. The [workflow](../../.github/workflows/deploy.yml) installs the locked dependencies, builds with Node.js 20, and publishes `game/dist/` to the `github-pages` environment. Local development and the separate regression workflow use Node.js 22 or later.
3. Open the deployment URL from the Actions run. Verify startup, the Ability Library icons, the Credits page, and the Windmere compatibility link.

## Build and deploy manually

Set the build working directory to `game`, install with `npm ci`, use `npm run build`, and publish `dist` relative to that directory. For a host that serves the game at a different path, run `npm run build -- --base=./`. Serve the game over HTTPS. If embedding it, verify pointer lock in the actual iframe configuration or use middle-drag look.

For a local check, run `npm run preview` from `game/` and open `/field-zero/` at the printed address.
