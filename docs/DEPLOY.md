# Deployment

Live at https://apps.alokm.com/darshan/, one of the owner's apps on a single Cloudflare
Pages site. That site is assembled and uploaded from its own repo, `alokm-apps`, checked
out next to this one:

```
cd ../alokm-apps && ./deploy.sh        # --preview for a preview URL, --local to look first
```

- **A push here deploys nothing.** The script builds whatever this checkout has on disk.
- It uploads every app together, each from its own checkout, so look at the state of the
  others too. Its README has the rest, rollback included.
- Until 2026-10-29 the site was at darshan.alokm.com, a Pages project of its own built from
  this repo. That address and project are gone; old links to it fail rather than redirect.

Node 22.12 or later is needed to build (Vite 8). Decision context: PLAN.md section 6
(hosting) and open question 2.

## Headers and rewrites

`public/_headers` is copied into `dist/` by Vite and sets caching. It relies on two
facts about the code: packs are fetched with `?v=<sha256>` from `manifest.json` (so
`/data/*` is immutable) and the app gunzips `*.bin.gz` itself (so no
`Content-Encoding` is set). `public/_redirects` holds four 200 rewrites, one per
language for a state inside the country and inside a page, so that a `/hi/...` deep
link gets the Hindi shell (and a page's own card) rather than the root one, and two
more for the same paths without a language. Their targets are directories (`/hi/`):
Pages drops a rule whose target ends in `index.html` as an infinite loop, which is why
the first four never ran until 2026-10-29 (`wrangler pages dev` prints the warning).
There is no catch-all rule: Pages applies a rewrite before the files, so `/*` would
hide every one of them.

## Under a path

The same code serves at a domain's root (the dev server, `npm run preview`) and under a
path of one. The path comes from Vite's `--base` (`import.meta.env.BASE_URL` in the code:
the data packs, the routes in `src/state/url.js`). The absolute URLs come from `SITE_URL`,
which is the live address unless it is set (`vite.config.js`: canonical, hreflang, Open
Graph and Twitter tags, and the address on the share card's title block). The deploy runs:

```
SITE_URL=https://apps.alokm.com/darshan npx vite build --base /darshan/
```

`deploy.sh` moves `_headers` and `_redirects` to its own site root with every path prefixed
by `/darshan`, so both files here keep root-relative paths. There, an unknown path gets the
apps site's 404 page rather than this app, which is why the rules without a language matter.

## Limits to keep in mind

- 25 MiB per file. A single 4096² 16-bit heightmap exceeds this: tile it or move it
  to R2 (see PLAN.md open question 1).
- 20,000 files per deployment.

## Verifying a deploy

```
curl -sI https://apps.alokm.com/darshan/hi/state/kerala | grep -iE 'HTTP|cache-control'
curl -sI https://apps.alokm.com/darshan/data/manifest.json | grep -i cache-control
```

The first should return 200 and `max-age=0, must-revalidate`, the second `no-cache`; hashed
assets under `/darshan/assets/` and packs under `/darshan/data/` should return `immutable`.
