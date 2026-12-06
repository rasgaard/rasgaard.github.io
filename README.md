# rasgaard.github.io

Jekyll source for https://rasgaard.com.

## Stack / build

- Jekyll 4.3 + kramdown (`Gemfile`, `_config.yml`). Plugins: `jekyll-feed`, `jekyll-sitemap`, `jekyll-seo-tag`.
- Commands (`Makefile`): `make install`, `make serve` (dev server), `make build` (`bundle exec jekyll build`), `make clean`, `make editor` (md editor on :8001).
- `tools/` is local tooling only (site-maintenance tools, not published), excluded from the site in `_config.yml`.
- `tools/editor/` is the markdown editor: stdlib-only Python server + single-page UI. `make editor` runs it on `127.0.0.1:8001`; `EDITOR_HOST` / `EDITOR_PORT` override that. It edits `_blog/`, `_projects/`, `_phd_status/` and the index pages, uploads images to `assets/attachments/<slug>/`, and can commit/pull/push via git.
- `tools/media/` is the Shelf media tracker (see [Media library](#media-library-media--toolsmedia)).
- Domain: `CNAME` → rasgaard.com. `404.html`, `robots.txt` at root.
- Home: `index.md` (layout `default`, bio + bluesky embed).

## Layouts & styling

- `_layouts/default.html`: single site chrome. Nav: PhD `/phd/`, Blog `/blog/`, Projects `/projects/`. Loads `/assets/css/style.css` always; Prism (code highlight) only if `tags` contains `code`; KaTeX + auto-render only if `tags` contains `math`.
- `_layouts/post.html` exists but unused — all content uses `layout: default`.
- Title pattern: `<title>{{ page.title }} | {{ site.title }}</title>`.

## Collections (source → list page → URL)

Defined in `_config.yml` under `collections:` with `output: true`:

| Source dir | List page | Permalink | Purpose |
|---|---|---|---|
| `_blog/` | `blog/index.md` | `/blog/:name/` | Long-form posts |
| `_projects/` | `projects/index.md` | `/projects/:name/` | Project archive with status filter |
| `_phd_status/` | `phd/index.md` (+ About text) | `/phd/status/:name/` | Monthly PhD updates |

List pages sort `site.<collection>` by `date` reversed. `projects/index.md` renders filterable cards (`all/ongoing/finished/idea/dropped`) via `status` frontmatter + `summary` + formatted date. `blog/index.md` and `phd/index.md` render simple `- YYYY, Month - <title>` lists.

## Frontmatter conventions

### `_projects/<slug>.md`
```yaml
---
title: Short human title
layout: default
date: YYYY-MM-DD  # use exact date if known (e.g. 2023-07-16), else month-end
status: ongoing | finished | idea | dropped  # must match a filter pill in projects/index.md
summary: One sentence, plain language, for the card grid.
---
```
Body convention: free-form prose after `# {{ page.title }}`. No fixed section headings; structure each project however suits it (see `_projects/msc-thesis.md`, `whisper-quant-sweep.md`). Include links, images (`assets/attachments/<slug>/`) and tables as needed.

### `_blog/<slug>.md`
```yaml
---
title: Post title
date: YYYY-MM-DD
layout: default
tags:
  - post
  - code  # optional: enables Prism
  - math  # optional: enables KaTeX
---
```
Body starts with `# {{page.title}}`. Images go in `assets/attachments/<slug>/` and are referenced as `/assets/attachments/<slug>/file.png`. Interactive figures in `assets/embeds/*.html`.

### `_phd_status/YYYY-month.md`
```yaml
---
title: Month title
layout: default
date: YYYY-MM-DD  # month-end
tags:
  - status
---
```
Body starts with `# {{ page.title }}`, free-form sections.

## Media library (`/media/` + `tools/media/`)

- `assets/data/media.json` is the single source of truth: a versioned list of books, films, and TV with status, start/finish dates, rating, review, tags, and optional cover. TV entries can be logged per season (`season`, with `seasons` for the series total) and carry `seasons_watched` progress, marked by tapping the season strip.
- `/media/` (`media/index.html`) is the public, read-only showcase. It fetches the JSON at runtime and renders type/status filters, a "Currently" strip, and a detail dialog. Styles in `assets/css/media.css`, behaviour in `assets/js/media.js`.
- `tools/media/` is the private editor PWA: stdlib-only Python server + mobile-first single-page UI. It reads/writes the same JSON, looks up metadata (Open Library for books; IMDb for films/TV by default, TMDB when `TMDB_API_KEY` is set; Wikidata fills in director/runtime/seasons after you pick a result), and installs to the iPhone home screen.
- Run: `make media` → <http://127.0.0.1:8002>. `MEDIA_HOST` / `MEDIA_PORT` override the bind address (use `100.114.99.64` for the tailnet); `MEDIA_DATA` points at another JSON file for testing. The app's `/library` route previews the public page with the current data.
- API keys (`OMDB_API_KEY` for IMDb/Rotten Tomatoes/Metacritic scores, optionally `TMDB_API_KEY`) are read from `~/.config/shelf/env` at startup (`KEY=value` lines, mode 600, outside the repo). Restart `make media` after changing it.
- `make icons` regenerates the PWA icons (`tools/media/static/icons/`) with the stdlib-only `gen_icons.py`.
- Publishing: the app writes `assets/data/media.json`; commit and push to update the public page. There is no auto-commit.

## Assets

- `assets/css/style.css` — all site CSS (incl. `.proj-grid`, `.proj-card`, `.pill-*`, `.filter-bar`).
- `assets/css/media.css` — the `/media/` library page.
- `assets/js/media.js` — the `/media/` library page.
- `assets/data/media.json` — the shared media library data.
- `assets/attachments/<project-or-post-slug>/image.png` — per-item images, e.g. `thesis/`, `whisper-encoder-pruning/`, `local-coding-agents/`.
- `assets/embeds/*.html` — standalone interactive embeds.

## How to add content

- **Project:** create `_projects/<slug>.md` with the frontmatter above + Goal/Report body. It appears automatically on `/projects/`. Date controls sort order (newest first).
- **Blog post:** create `_blog/<slug>.md` with frontmatter above. Appears on `/blog/`.
- **PhD update:** create `_phd_status/YYYY-month.md`. Appears on `/phd/`.
- Always run `make build` to verify (Jekyll must exit `done`, no warnings about missing frontmatter).
