#!/usr/bin/env python3
"""Shelf - a small, mobile-first media tracker (PWA) for the tailnet.

Run:   python3 tools/media/server.py        (or: make media)
Open:  http://127.0.0.1:8002

Data lives in assets/data/media.json so the public /media/ page and this app
share one source of truth.  Stdlib only - no pip install needed.

Environment:
  MEDIA_HOST   bind address   (default 127.0.0.1; use 100.114.99.64 on the tailnet)
  MEDIA_PORT   bind port      (default 8002)
  MEDIA_DATA   data file      (default <repo>/assets/data/media.json)
  TMDB_API_KEY optional; when set, film/TV search uses TMDB instead of IMDb
  OMDB_API_KEY optional; adds IMDb, Rotten Tomatoes and Metacritic scores

Keys can also live in ~/.config/shelf/env (KEY=value lines, mode 600), which
is read at startup so `make media` picks them up.  Never commit that file.
"""
import json
import mimetypes
import os
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

def load_env_file(path):
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file(Path(os.environ.get("SHELF_ENV_FILE", Path.home() / ".config" / "shelf" / "env")))

ROOT = Path(__file__).resolve().parents[2]  # repo root (tools/media/server.py)
HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
DEFAULT_DATA = ROOT / "assets" / "data" / "media.json"
DATA = Path(os.environ.get("MEDIA_DATA", DEFAULT_DATA)).resolve()
PAGE = ROOT / "media" / "index.html"
HOST = os.environ.get("MEDIA_HOST", "127.0.0.1")
PORT = int(os.environ.get("MEDIA_PORT", "8002"))
TMDB_KEY = os.environ.get("TMDB_API_KEY", "").strip()
OMDB_KEY = os.environ.get("OMDB_API_KEY", "").strip()
OMDB_BASE = os.environ.get("OMDB_BASE", "https://www.omdbapi.com/")
MAX_BODY = 1_000_000

TYPES = {"book", "movie", "tv"}
STATUSES = {"want", "in_progress", "finished", "dropped"}
BOOK_FORMATS = {"", "paperback", "hardcover", "ebook", "audiobook"}
LOCK = threading.Lock()


# ---------------------------------------------------------------- data helpers

def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def load_data():
    if not DATA.exists():
        return {"version": 1, "updated": now_iso(), "items": []}
    try:
        with DATA.open(encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"could not read {DATA}: {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"{DATA} is not a JSON object")
    data.setdefault("version", 1)
    data.setdefault("updated", now_iso())
    if not isinstance(data.get("items"), list):
        data["items"] = []
    return data


def save_data(data):
    DATA.parent.mkdir(parents=True, exist_ok=True)
    data["updated"] = now_iso()
    tmp = DATA.with_name(DATA.name + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, DATA)


def clean_str(value, limit=200):
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    return value.strip()[:limit]


def clean_int(value, lo=1, hi=100000):
    if value in (None, "", False):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    if number < lo or number > hi:
        return None
    return number


def clean_bool(value):
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


def clean_seasons(value):
    """A sorted, unique list of season numbers."""
    if not isinstance(value, list):
        return []
    numbers = set()
    for item in value:
        number = clean_int(item, 1, 1000)
        if number:
            numbers.add(number)
    return sorted(numbers)


def clean_timestamp(value):
    """An ISO date or datetime; a bare date becomes noon local time."""
    text = clean_str(value, 40)
    if not text:
        return ""
    try:
        if len(text) == 10:
            day = date.fromisoformat(text)
            return datetime.combine(day, datetime.min.time().replace(hour=12)).astimezone().isoformat(timespec="seconds")
        return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone().isoformat(timespec="seconds")
    except ValueError:
        return ""


def clean_date(value):
    value = clean_str(value, 10)
    if not value:
        return ""
    try:
        date.fromisoformat(value)
    except ValueError:
        return ""
    return value


def clean_url(value, limit=600):
    value = clean_str(value, limit)
    if not value:
        return ""
    if value.startswith("//"):
        value = "https:" + value
    if not re.match(r"^https?://", value, re.I):
        return ""
    return value


def slugify(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text[:48] or "item"


def clean_details(value):
    """Keep only the detail fields we store, with sane lengths.  Anything else is dropped."""
    if not isinstance(value, dict):
        return {}
    stored = {}
    synopsis = clean_str(value.get("synopsis"), 1200)
    if synopsis:
        stored["synopsis"] = synopsis
    for key in ("genres", "cast"):
        items = value.get(key)
        if isinstance(items, list):
            cleaned = [clean_str(item, 80) for item in items[:12] if isinstance(item, str)]
            cleaned = [item for item in cleaned if item]
            if cleaned:
                stored[key] = cleaned
    if not stored:
        return {}
    stored["fetched"] = now_iso()
    return stored


def fetch_details_for(item):
    """Synopsis, genres and cast for an entry added from search.  Empty when unavailable."""
    source = item.get("source")
    source_id = item.get("source_id")
    if not source_id or source not in {"imdb", "openlibrary"}:
        return {}
    if source == "openlibrary" and not re.match(r"^/works/OL\d+W$", source_id):
        return {}
    if source == "imdb" and not re.match(r"^tt\d{1,10}$", source_id):
        return {}
    try:
        detail = details(source, item["type"], source_id)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"details skipped for {item.get('id')}: {exc}", flush=True)
        return {}
    stored = {key: detail[key] for key in ("synopsis", "genres", "cast") if detail.get(key)}
    if not stored:
        return {}
    stored["fetched"] = now_iso()
    return stored


def normalize(payload, existing=None):
    if not isinstance(payload, dict):
        raise ValueError("expected a JSON object")
    mtype = clean_str(payload.get("type", existing.get("type") if existing else ""), 10).lower()
    if mtype not in TYPES:
        raise ValueError("type must be book, movie or tv")
    title = clean_str(payload.get("title", existing.get("title") if existing else ""), 300)
    if not title:
        raise ValueError("title is required")
    status = clean_str(payload.get("status", existing.get("status") if existing else "want"), 20).lower()
    if status not in STATUSES:
        status = "want"

    rating = payload.get("rating", existing.get("rating") if existing else None)
    if rating in (None, ""):
        rating = None
    else:
        try:
            rating = round(float(rating) * 4) / 4
        except (TypeError, ValueError):
            rating = None
        if rating is not None:
            rating = max(0.5, min(5.0, rating))

    tags_raw = payload.get("tags", existing.get("tags") if existing else [])
    if isinstance(tags_raw, str):
        tags_raw = tags_raw.split(",")
    tags = []
    seen = set()
    if isinstance(tags_raw, list):
        for tag in tags_raw:
            tag = clean_str(tag, 40)
            key = tag.lower()
            if tag and key not in seen:
                tags.append(tag)
                seen.add(key)
    tags = tags[:12]

    fmt = clean_str(payload.get("format", existing.get("format") if existing else ""), 20).lower()
    if fmt not in BOOK_FORMATS:
        fmt = ""

    def pick(key, fallback=None):
        if key in payload:
            return payload[key]
        return existing.get(key, fallback) if existing else fallback

    total_seasons = clean_int(pick("seasons"), 1, 1000) if mtype == "tv" else None
    watched_seasons = clean_seasons(pick("seasons_watched")) if mtype == "tv" else []
    if total_seasons:
        watched_seasons = [number for number in watched_seasons if number <= total_seasons]

    return {
        "id": existing["id"] if existing else f"{mtype}-{slugify(title)}-{uuid.uuid4().hex[:4]}",
        "type": mtype,
        "title": title,
        "creator": clean_str(pick("creator"), 200),
        "year": clean_int(pick("year"), 1, 3000),
        "status": status,
        "rating": rating,
        "started": clean_date(pick("started")),
        "finished": clean_date(pick("finished")),
        "format": fmt if mtype == "book" else "",
        "pages": clean_int(pick("pages"), 1, 100000) if mtype == "book" else None,
        "runtime": clean_int(pick("runtime"), 1, 10000) if mtype == "movie" else None,
        "seasons": total_seasons,
        "season": clean_int(pick("season"), 1, 100) if mtype == "tv" else None,
        "seasons_watched": watched_seasons,
        "review": clean_str(pick("review"), 5000),
        "tags": tags,
        "cover": clean_url(pick("cover")),
        "source": clean_str(pick("source"), 30),
        "source_id": clean_str(pick("source_id"), 200),
        "source_url": clean_url(pick("source_url")),
        "added": existing.get("added", now_iso()) if existing else (clean_timestamp(payload.get("added")) or now_iso()),
        "updated": now_iso(),
        **({"details": existing["details"]} if existing and existing.get("details") else {}),
    }


# -------------------------------------------------------------- metadata lookup

def http_json(url, timeout=10):
    request = urllib.request.Request(
        url, headers={"User-Agent": "shelf/1.0 (personal media tracker)"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def lookup_books(query):
    params = {
        "q": query,
        "limit": "8",
        "fields": "key,title,author_name,first_publish_year,cover_i,number_of_pages_median,ratings_count,want_to_read_count",
    }
    data = http_json("https://openlibrary.org/search.json?" + urllib.parse.urlencode(params))
    results = []
    for doc in data.get("docs", []):
        title = clean_str(doc.get("title"), 300)
        if not title or BOOK_NOISE.search(title):
            continue
        if len(results) >= 8:
            break
        authors = doc.get("author_name") or []
        creator = ", ".join(clean_str(a, 80) for a in authors[:2] if a)
        cover = ""
        if doc.get("cover_i"):
            cover = f"https://covers.openlibrary.org/b/id/{doc['cover_i']}-M.jpg"
        key = clean_str(doc.get("key"), 200)
        results.append({
            "type": "book",
            "title": title,
            "creator": creator,
            "year": doc.get("first_publish_year"),
            "cover": cover,
            "pages": doc.get("number_of_pages_median"),
            "runtime": None,
            "seasons": None,
            "description": "",
            "source": "openlibrary",
            "source_id": key,
            "source_url": ("https://openlibrary.org" + key) if key else "",
            "popularity": int(doc.get("ratings_count") or 0) + int(doc.get("want_to_read_count") or 0),
        })
    return results


WIKIDATA_API = "https://www.wikidata.org/w/api.php"
IMDB_SUGGEST = "https://v3.sg.media-imdb.com/suggestion/{letter}/{query}.json"
IMDB_KINDS = {"movie": {"feature", "TV movie"}, "tv": {"TV series", "TV mini-series"}}
BOOK_NOISE = re.compile(r"summary|sparknotes|study guide|workbook|test prep|cliffs ?notes", re.I)
CACHE_TTL = 3600
_cache = {}
_cache_lock = threading.Lock()


def cached(key, build):
    """Memoise successful lookups for an hour; errors are never cached."""
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL:
            return hit[1]
    value = build()
    with _cache_lock:
        _cache[key] = (now, value)
    return value


def wb_value(claim):
    return claim.get("mainsnak", {}).get("datavalue", {}).get("value")


def wb_entity_ids(claims, prop):
    ids = []
    for claim in claims.get(prop, []) or []:
        value = wb_value(claim)
        if isinstance(value, dict) and value.get("id"):
            ids.append(value["id"])
    return ids


def wb_quantity(claims, prop):
    for claim in claims.get(prop, []) or []:
        value = wb_value(claim)
        if isinstance(value, dict):
            try:
                return float(value.get("amount", ""))
            except (TypeError, ValueError):
                continue
    return None


def wikidata(params):
    data = http_json(WIKIDATA_API + "?" + urllib.parse.urlencode(params))
    if "error" in data:
        raise ValueError(f"wikidata: {data['error'].get('info') or data['error'].get('code')}")
    return data


def entity_labels(ids):
    ids = [entity_id for entity_id in ids if entity_id]
    if not ids:
        return {}
    params = {
        "action": "wbgetentities",
        "ids": "|".join(ids[:50]),
        "props": "labels",
        "languages": "en|mul",
        "format": "json",
    }
    data = wikidata(params)
    labels = {}
    for entity_id, entity in data.get("entities", {}).items():
        names = entity.get("labels", {})
        label = (names.get("en", {}) or {}).get("value") or (names.get("mul", {}) or {}).get("value")
        if label:
            labels[entity_id] = label
    return labels


IMDB_KIND_TYPE = {"feature": "movie", "TV movie": "movie", "TV series": "tv", "TV mini-series": "tv"}


def imdb_results(query, kinds, limit=8):
    """IMDb suggestions for a query.  `kinds` maps IMDb's kind labels to our types."""
    lowered = query.lower()
    letter = lowered[:1] if lowered[:1].isalnum() else "x"
    url = IMDB_SUGGEST.format(letter=letter, query=urllib.parse.quote(lowered))
    data = http_json(url)
    results = []
    for row in data.get("d") or []:
        kind = kinds.get(str(row.get("q") or ""))
        if not kind:
            continue
        imdb_id = str(row.get("id") or "")
        title = clean_str(row.get("l"), 300)
        if not title or not re.match(r"^tt\d+$", imdb_id):
            continue
        cover = ""
        image = ((row.get("i") or {}).get("imageUrl") or "")
        if image.startswith("https://"):
            cover = re.sub(r"\._V1_.*\.(jpg|png)$", r"._V1_UX380_.jpg", image)
        year = row.get("y")
        if not isinstance(year, int) and not cover:
            continue
        words = [word for word in re.findall(r"[a-z0-9]+", lowered) if len(word) >= 4]
        if words and not any(word in title.lower() for word in words):
            continue
        results.append({
            "type": kind,
            "title": title,
            "creator": "",
            "year": year if isinstance(year, int) else None,
            "cover": clean_url(cover),
            "pages": None,
            "runtime": None,
            "seasons": None,
            "description": clean_str(row.get("s"), 200),
            "source": "imdb",
            "source_id": imdb_id,
            "source_url": f"https://www.imdb.com/title/{imdb_id}/",
            "popularity": round(1_000_000 / rank) if (rank := row.get("rank")) and isinstance(rank, int) and rank > 0 else 0,
        })
        if len(results) >= limit:
            break
    return results


def lookup_imdb(query, mtype):
    """Keyless film/TV search via IMDb's public suggestion endpoint (title, year, poster, cast)."""
    return imdb_results(query, {kind: mtype for kind in IMDB_KINDS[mtype]})


def rank_mixed(query, *groups):
    """One list across kinds.  Exact titles first, then partial matches.  Within a tier
    each kind's most popular item is ranked first, so films, shows and books take turns
    without a popular kind burying the others."""
    wanted = " ".join(query.lower().split())
    items = [dict(result) for group in groups for result in group]

    def tier(result):
        title = " ".join(result["title"].lower().split())
        if title == wanted:
            return 0
        if title.startswith(wanted) or wanted.startswith(title):
            return 1
        return 2

    top = {}
    for result in items:
        top[result["type"]] = max(top.get(result["type"], 0), result.get("popularity", 0))
    for result in items:
        best = top[result["type"]]
        result["_share"] = result.get("popularity", 0) / best if best else 0

    ranked = sorted(items, key=lambda r: (tier(r), -r["_share"], -r.get("popularity", 0)))
    for result in ranked:
        result.pop("_share", None)
    return ranked[:14]


def lookup_all(query):
    with ThreadPoolExecutor(max_workers=2) as pool:
        books = pool.submit(lambda: cached(("book", query.lower()), lambda: lookup_books(query)))
        titles = pool.submit(lambda: cached(("imdb-all", query.lower()), lambda: imdb_results(query, IMDB_KIND_TYPE, limit=12)))
        books, titles = books.result(), titles.result()
    return rank_mixed(query, books[:6], titles)


def wikipedia_summary(title):
    """Lead paragraph of the English Wikipedia article, as a keyless synopsis."""
    if not title:
        return ""
    slug = urllib.parse.quote(title.replace(" ", "_"), safe="_()")
    try:
        data = http_json(f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return ""
        raise
    return clean_str(data.get("extract"), 1200)


def details_openlibrary(work_id):
    data = http_json(f"https://openlibrary.org{work_id}.json")
    description = data.get("description")
    if isinstance(description, dict):
        description = description.get("value")
    text = " ".join(re.sub(r"\*+", "", str(description or "")).split())
    genres = []
    for raw in data.get("subjects") or []:
        subject = clean_str(raw, 80)
        if subject.lower().startswith("genre:"):
            subject = subject[6:].strip()
        elif ":" in subject or any(word in subject.lower() for word in ("bestseller", "new york times", "reviewed")):
            continue
        if subject and subject.lower() not in {g.lower() for g in genres}:
            genres.append(subject)
        if len(genres) >= 8:
            break
    return {"synopsis": clean_str(text, 1200), "genres": genres, "cast": []}


def enrich_imdb(imdb_id, mtype):
    """Director/creator, runtime, seasons, genres, cast and synopsis for one title.

    Wikidata is found by IMDb ID (P345).  Called when a result is picked and again
    when it is saved, so the details are stored with the entry.
    """
    search = wikidata({
        "action": "query",
        "list": "search",
        "format": "json",
        "srsearch": f"haswbstatement:P345={imdb_id}",
        "srlimit": "1",
    })
    hits = search.get("query", {}).get("search", [])
    if not hits:
        return {}
    qid = hits[0]["title"]
    data = wikidata({
        "action": "wbgetentities",
        "ids": qid,
        "props": "claims|sitelinks",
        "sitefilter": "enwiki",
        "format": "json",
    })
    entity = data.get("entities", {}).get(qid, {})
    claims = entity.get("claims", {})
    wiki_title = (entity.get("sitelinks", {}).get("enwiki", {}) or {}).get("title", "")
    if mtype == "tv":
        creator_ids = wb_entity_ids(claims, "P170") or wb_entity_ids(claims, "P57")
    else:
        creator_ids = wb_entity_ids(claims, "P57") or wb_entity_ids(claims, "P170")
    genre_ids = wb_entity_ids(claims, "P136")[:6]
    cast_ids = wb_entity_ids(claims, "P161")[:6]
    labels = entity_labels(creator_ids[:2] + genre_ids + cast_ids)
    creator = ", ".join(labels[pid] for pid in creator_ids[:2] if pid in labels)
    detail = {
        "creator": creator,
        "runtime": None,
        "seasons": None,
        "synopsis": wikipedia_summary(wiki_title),
        "genres": [labels[pid] for pid in genre_ids if pid in labels],
        "cast": [labels[pid] for pid in cast_ids if pid in labels],
    }
    if mtype == "movie":
        minutes = wb_quantity(claims, "P2047")
        detail["runtime"] = max(1, round(minutes)) if minutes else None
    else:
        count = wb_quantity(claims, "P2437")
        detail["seasons"] = max(1, int(count)) if count else None
    return detail


def lookup_tmdb(query, mtype):
    kind = "movie" if mtype == "movie" else "tv"
    params = {
        "api_key": TMDB_KEY,
        "query": query,
        "include_adult": "false",
        "language": "en-US",
        "page": "1",
    }
    data = http_json(f"https://api.themoviedb.org/3/search/{kind}?" + urllib.parse.urlencode(params))
    results = []
    for row in data.get("results", [])[:8]:
        title = clean_str(row.get("title") or row.get("name"), 300)
        if not title:
            continue
        released = clean_str(row.get("release_date") or row.get("first_air_date"), 10)
        year = int(released[:4]) if len(released) >= 4 and released[:4].isdigit() else None
        cover = ""
        if row.get("poster_path"):
            cover = "https://image.tmdb.org/t/p/w342" + row["poster_path"]
        results.append({
            "type": mtype,
            "title": title,
            "creator": "",
            "year": year,
            "cover": cover,
            "pages": None,
            "runtime": None,
            "seasons": None,
            "description": clean_str(row.get("overview"), 600),
            "source": "tmdb",
            "source_id": str(row.get("id") or ""),
            "source_url": f"https://www.themoviedb.org/{kind}/{row.get('id')}",
        })
    return results


def lookup(query, mtype):
    if mtype == "all":
        return lookup_all(query)
    if mtype == "book":
        return cached(("book", query.lower()), lambda: lookup_books(query))
    if TMDB_KEY:
        return cached((mtype, query.lower()), lambda: lookup_tmdb(query, mtype))
    return cached((mtype, query.lower()), lambda: lookup_imdb(query, mtype))


def omdb_one(imdb_id):
    url = OMDB_BASE + "?" + urllib.parse.urlencode({"i": imdb_id, "apikey": OMDB_KEY})
    data = http_json(url)
    if data.get("Response") != "True":
        return {}

    def value(raw):
        return "" if raw in (None, "", "N/A") else str(raw)

    rotten = next((row.get("Value") for row in data.get("Ratings", []) or []
                   if row.get("Source") == "Rotten Tomatoes"), "")
    return {
        "imdb": value(data.get("imdbRating")),
        "votes": value(data.get("imdbVotes")),
        "rt": value(rotten),
        "metascore": value(data.get("Metascore")),
    }


def omdb_ratings(imdb_ids):
    """Scores for several titles at once.  Cached per title: a day for hits, an hour for misses."""
    results = {}
    missing = []
    now = time.time()
    with _cache_lock:
        for imdb_id in imdb_ids:
            hit = _cache.get(("omdb", imdb_id))
            if hit and now - hit[0] < (86400 if hit[1] else 3600):
                results[imdb_id] = hit[1]
            else:
                missing.append(imdb_id)
    if missing:
        with ThreadPoolExecutor(max_workers=6) as pool:
            fetched = list(pool.map(omdb_one, missing))
        with _cache_lock:
            for imdb_id, rating in zip(missing, fetched):
                _cache[("omdb", imdb_id)] = (time.time(), rating)
                results[imdb_id] = rating
    return results


def details(source, mtype, source_id):
    key = ("details", source, mtype, source_id)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < CACHE_TTL:
            return hit[1]
    if source == "openlibrary":
        detail = details_openlibrary(source_id)
    else:
        detail = enrich_imdb(source_id, mtype)
    if any(detail.get(field) for field in ("creator", "runtime", "seasons", "synopsis")):
        with _cache_lock:
            _cache[key] = (time.time(), detail)
    return detail


def provider_name(mtype):
    if mtype == "all":
        return "mixed"
    if mtype == "book":
        return "openlibrary"
    return "tmdb" if TMDB_KEY else "imdb"


def lookup_error(exc):
    if isinstance(exc, urllib.error.HTTPError) and exc.code == 429:
        return "The lookup service is rate-limiting requests. Try again in a minute, or add the entry by hand."
    return f"lookup failed: {exc}"


# ------------------------------------------------------------------ HTTP server

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/png", ".png")


def serve_file(handler, path, cache="no-cache"):
    try:
        body = path.read_bytes()
    except OSError:
        handler.send_error(404)
        return
    ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    handler.send_response(200)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", cache)
    if path.name == "sw.js":
        handler.send_header("Service-Worker-Allowed", "/")
    handler.end_headers()
    handler.wfile.write(body)


def preview_html():
    text = PAGE.read_text(encoding="utf-8")
    body = re.sub(r"^---\s*\n.*?\n---\s*\n", "", text, count=1, flags=re.S)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Library preview | Rasmus Aagaard</title>
<link rel="stylesheet" href="/assets/css/style.css">
<link rel="stylesheet" href="/assets/css/media.css">
<style>
  .preview-badge {{ position: fixed; right: 12px; bottom: 12px; z-index: 10;
    font: 600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    letter-spacing: .08em; text-transform: uppercase; color: #fffef9;
    background: #8b7355; border-radius: 999px; padding: 6px 12px; opacity: .85; }}
</style>
</head>
<body>
<nav class="site-nav">
  <a href="/library" class="site-name">Rasmus Aagaard</a>
  <div class="nav-links">
    <a href="https://rasgaard.com/phd/">PhD</a>
    <a href="https://rasgaard.com/blog/">Blog</a>
    <a href="https://rasgaard.com/projects/">Projects</a>
    <a href="/library">Library</a>
  </div>
</nav>
<main class="wide"><article>{body}</article></main>
<div class="preview-badge">preview</div>
<script src="/assets/js/media.js" defer></script>
</body>
</html>"""


class Handler(BaseHTTPRequestHandler):
    server_version = "Shelf/1.0"

    def log_message(self, fmt, *args):
        print(f"[{datetime.now().strftime('%H:%M:%S')}] {self.address_string()} {fmt % args}")

    # -- response helpers ---------------------------------------------------
    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, obj)

    def _error(self, code, message):
        self._json({"error": message}, code)

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ValueError("empty request body")
        if length > MAX_BODY:
            raise ValueError("request body too large")
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("invalid JSON") from exc

    def _safe_static(self, rel):
        path = (STATIC / rel).resolve()
        if STATIC not in path.parents and path != STATIC:
            return None
        return path if path.is_file() else None

    # -- GET ----------------------------------------------------------------
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(parsed.path)

        if path == "/api/health":
            try:
                data = load_data()
            except RuntimeError as exc:
                return self._error(500, str(exc))
            return self._json({"ok": True, "items": len(data["items"]), "updated": data.get("updated")})

        if path == "/api/items":
            try:
                return self._json(load_data())
            except RuntimeError as exc:
                return self._error(500, str(exc))

        if path == "/api/lookup":
            query = (urllib.parse.parse_qs(parsed.query).get("q") or [""])[0].strip()
            mtype = (urllib.parse.parse_qs(parsed.query).get("type") or ["book"])[0]
            if not query:
                return self._error(400, "missing q")
            if mtype not in TYPES | {"all"}:
                return self._error(400, "bad type")
            try:
                results = lookup(query, mtype)
            except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as exc:
                return self._json({"results": [], "error": lookup_error(exc)})
            return self._json({"results": results, "provider": provider_name(mtype)})

        if path == "/api/ratings":
            if not OMDB_KEY:
                return self._json({"ratings": {}, "error": "No OMDb key configured"})
            ids = [part for part in (urllib.parse.parse_qs(parsed.query).get("ids") or [""])[0].split(",") if part]
            ids = [part for part in ids if re.match(r"^tt\d{1,10}$", part)][:12]
            if not ids:
                return self._error(400, "no valid ids")
            try:
                return self._json({"ratings": omdb_ratings(ids)})
            except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as exc:
                return self._json({"ratings": {}, "error": lookup_error(exc)})

        if path == "/api/details":
            params = urllib.parse.parse_qs(parsed.query)
            source = (params.get("source") or ["imdb"])[0]
            source_id = (params.get("id") or [""])[0]
            mtype = (params.get("type") or [""])[0]
            if source == "openlibrary" and mtype == "book" and re.match(r"^/works/OL\d+W$", source_id):
                pass
            elif source == "imdb" and mtype in {"movie", "tv"} and re.match(r"^tt\d{1,10}$", source_id):
                pass
            else:
                return self._error(400, "bad source, type or id")
            try:
                detail = details(source, mtype, source_id)
            except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as exc:
                return self._json({"error": lookup_error(exc)})
            return self._json(detail)

        if path == "/api/export":
            try:
                data = load_data()
            except RuntimeError as exc:
                return self._error(500, str(exc))
            return self._send(
                200,
                json.dumps(data, ensure_ascii=False, indent=2),
                "application/json; charset=utf-8",
                {"Content-Disposition": f'attachment; filename="shelf-backup-{date.today().isoformat()}.json"'},
            )

        if path == "/library":
            try:
                html = preview_html()
            except OSError:
                return self._error(404, "media page not found")
            return self._send(200, html, "text/html; charset=utf-8")

        if path in ("/", "/index.html"):
            return serve_file(self, STATIC / "index.html")
        if path == "/app.css":
            return serve_file(self, STATIC / "app.css")
        if path == "/app.js":
            return serve_file(self, STATIC / "app.js")
        if path == "/manifest.webmanifest":
            return serve_file(self, STATIC / "manifest.webmanifest")
        if path == "/sw.js":
            return serve_file(self, STATIC / "sw.js")
        if path == "/favicon.ico":
            return serve_file(self, STATIC / "icons" / "favicon-32.png", "public, max-age=86400")
        if path.startswith("/icons/"):
            static = self._safe_static(path.lstrip("/"))
            if static:
                return serve_file(self, static, "public, max-age=86400")
            return self._error(404, "not found")

        # Repo assets used by the public /media/ preview.
        if path == "/assets/data/media.json":
            return serve_file(self, DATA)
        if path.startswith("/assets/"):
            target = (ROOT / path.lstrip("/")).resolve()
            assets = (ROOT / "assets").resolve()
            if (assets in target.parents) and target.is_file():
                return serve_file(self, target)
            return self._error(404, "not found")

        return self._error(404, "not found")

    # -- POST ---------------------------------------------------------------
    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if path != "/api/items":
            return self._error(404, "not found")
        try:
            payload = self._read_json()
            item = normalize(payload)
            stored = clean_details(payload.get("details")) or fetch_details_for(item)
            if stored:
                item["details"] = stored
            with LOCK:
                data = load_data()
                data["items"].append(item)
                save_data(data)
            return self._json(item, 201)
        except ValueError as exc:
            return self._error(400, str(exc))
        except RuntimeError as exc:
            return self._error(500, str(exc))

    # -- PUT ----------------------------------------------------------------
    def do_PUT(self):
        match = re.match(r"^/api/items/([A-Za-z0-9._-]+)$", urllib.parse.urlparse(self.path).path)
        if not match:
            return self._error(404, "not found")
        item_id = match.group(1)
        try:
            payload = self._read_json()
            with LOCK:
                data = load_data()
                for index, old in enumerate(data["items"]):
                    if old.get("id") == item_id:
                        item = normalize(payload, old)
                        data["items"][index] = item
                        save_data(data)
                        return self._json(item)
            return self._error(404, "item not found")
        except ValueError as exc:
            return self._error(400, str(exc))
        except RuntimeError as exc:
            return self._error(500, str(exc))

    # -- DELETE -------------------------------------------------------------
    def do_DELETE(self):
        match = re.match(r"^/api/items/([A-Za-z0-9._-]+)$", urllib.parse.urlparse(self.path).path)
        if not match:
            return self._error(404, "not found")
        item_id = match.group(1)
        try:
            with LOCK:
                data = load_data()
                before = len(data["items"])
                data["items"] = [item for item in data["items"] if item.get("id") != item_id]
                if len(data["items"]) == before:
                    return self._error(404, "item not found")
                save_data(data)
        except RuntimeError as exc:
            return self._error(500, str(exc))
        return self._json({"deleted": item_id})


def main():
    DATA.parent.mkdir(parents=True, exist_ok=True)
    if not DATA.exists():
        save_data({"version": 1, "items": []})
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Shelf running at http://{HOST}:{PORT}  (data: {DATA})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
