# Static hosting and GitHub Pages

FIELD ZERO builds to `game/dist/`. Vite uses a relative base. Upload the entire output directory and serve the entry point from the directory URL with a trailing slash. The compatibility map is selected with `?map=windmere`. The game needs no server-side routes or environment secrets.

## Prepare the GitHub repository

Resolve the [publication decisions](PUBLICATION.md) first. Create an empty repository with the approved owner and visibility. For this workspace, Git starts on an unborn local `main` branch. Inspect and stage the reviewed project files, then create the first commit. Connect the repository using its actual owner and name:

```sh
git status --short --ignored
git add .
git diff --cached --stat
git commit -m "Prepare FIELD ZERO development repository"
git remote add origin https://github.com/OWNER/REPOSITORY.git
git push -u origin main
```

If a remote already exists, verify its URL and history before updating it. The CI workflow builds and runs the physics and Breakwater suites on Linux for pushes and pull requests.

## Publish to GitHub Pages after approval

1. In the repository's **Settings → Pages**, choose **GitHub Actions** as the source.
2. Set the repository Actions variable `FIELD_ZERO_ENABLE_PAGES=true` and restrict the `github-pages` environment to the default branch where available.
3. From the default branch, run **Deploy to GitHub Pages** from the Actions tab. The workflow is manual and deploys `game/dist/`.
4. Open the Pages directory URL and verify startup, the Ability Library icons, the Credits page, and the Windmere compatibility link. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Build and deploy manually

Set the build working directory to `game`, install with `npm ci`, use `npm run build`, and publish `dist` relative to that directory. With a repository-root configuration the equivalent commands are `npm ci --prefix game` and `npm run build --prefix game`, with output `game/dist`. Use those settings for Cloudflare Pages, Netlify, Vercel, or another static host. Serve the game over HTTPS. If embedding it, verify pointer lock in the actual iframe configuration or use middle-drag look.

For a local check, run `npm run preview` from `game/`. To test a deployment prefix, place a copy of `dist/` at a nested directory on any local static server and open that directory with a trailing slash.
