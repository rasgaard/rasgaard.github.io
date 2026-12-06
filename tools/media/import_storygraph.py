#!/usr/bin/env python3
"""Import a StoryGraph CSV export into a Shelf library file.

  python3 tools/media/import_storygraph.py --input export.csv --output /tmp/staging.json
  python3 tools/media/import_storygraph.py --input export.csv --output assets/data/media.json --merge
  python3 tools/media/import_storygraph.py --input export.csv            # prints a report only

Writes a normalised library document (same shape the server produces).  Rows go
through the server's own normalize(), so everything is validated and cleaned the
same way as an entry added in the app.  No network access; covers are Open
Library URLs by ISBN, which the browser loads lazily and skips when missing.
"""
import argparse
import csv
import importlib.util
import json
import re
import sys
from datetime import date, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent

STATUS = {"read": "finished", "to-read": "want", "did-not-finish": "dropped", "currently-reading": "in_progress"}
FORMAT = {"paperback": "paperback", "hardcover": "hardcover", "audio": "audiobook", "digital": "ebook", "ebook": "ebook"}
ISO_BOOK = re.compile(r"^(97[89]\d{10}|\d{9}[\dXx])$")


def load_server():
    spec = importlib.util.spec_from_file_location("shelf_server", HERE / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_day(text):
    """StoryGraph writes 2024/11 or 2024/11/23.  Month-only resolves to the 1st."""
    text = text.strip()
    if not text:
        return ""
    parts = text.split("/")
    try:
        year = int(parts[0])
        month = int(parts[1]) if len(parts) > 1 else 1
        day = int(parts[2]) if len(parts) > 2 else 1
        return date(year, month, day).isoformat()
    except (ValueError, IndexError):
        return ""


def read_dates(row):
    """(started, finished) from the most recent read, then Last Date Read."""
    started = finished = ""
    first = (row.get("Dates Read") or "").split(",")[0].strip()
    if first:
        if "-" in first:
            a, b = first.split("-", 1)
            started, finished = parse_day(a), parse_day(b)
        else:
            finished = parse_day(first)
    last = parse_day(row.get("Last Date Read") or "")
    if last and not finished:
        finished = last
    return started, finished


def isbn_of(row):
    value = (row.get("ISBN/UID") or "").strip()
    return value if ISO_BOOK.match(value) else ""


def build_row(row, normalize, report):
    status = STATUS.get((row.get("Read Status") or "").strip())
    if not status:
        report["skipped"].append((row.get("Title") or "?", "unknown read status"))
        return None
    title = (row.get("Title") or "").strip()
    if not title:
        report["skipped"].append(("<empty title>", "no title"))
        return None
    started, finished = read_dates(row)
    if status == "want":
        started = finished = ""
    isbn = isbn_of(row)
    rating = (row.get("Star Rating") or "").strip()
    moods = []
    for mood in (row.get("Moods") or "").split(","):
        mood = mood.strip().lower()
        if mood and mood not in moods:
            moods.append(mood)
    payload = {
        "type": "book",
        "title": title,
        "creator": (row.get("Authors") or "").strip(),
        "status": status,
        "rating": float(rating) if rating else None,
        "started": started,
        "finished": finished,
        "format": FORMAT.get((row.get("Format") or "").strip().lower(), ""),
        "review": (row.get("Review") or "").strip(),
        "tags": moods,
        "cover": f"https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg" if isbn else "",
        "source": "storygraph",
        "source_id": isbn or (row.get("ISBN/UID") or "").strip(),
        "added": parse_day(row.get("Date Added") or ""),
    }
    try:
        item = normalize(payload)
    except ValueError as exc:
        report["skipped"].append((title, str(exc)))
        return None
    return item


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True, help="StoryGraph CSV export")
    ap.add_argument("--output", help="write a library JSON file here (omit for a report only)")
    ap.add_argument("--merge", action="store_true", help="append rows not already in the output file")
    ap.add_argument("--replace", action="store_true", help="allow writing over an existing library file")
    args = ap.parse_args()

    server = load_server()
    rows = list(csv.DictReader(open(args.input, encoding="utf-8-sig")))
    report = {"skipped": []}
    items = []
    for row in rows:
        item = build_row(row, server.normalize, report)
        if item:
            items.append(item)

    by_status = {}
    for item in items:
        by_status[item["status"]] = by_status.get(item["status"], 0) + 1
    print(f"rows: {len(rows)}  imported: {len(items)}  skipped: {len(report['skipped'])}")
    print("by status:", dict(sorted(by_status.items())))
    print("rated:", sum(1 for i in items if i["rating"]), " with review:", sum(1 for i in items if i["review"]),
          " with cover:", sum(1 for i in items if i["cover"]), " with tags:", sum(1 for i in items if i["tags"]))
    print("read with a finish date:", sum(1 for i in items if i["status"] == "finished" and i["finished"]),
          "/", by_status.get("finished", 0))
    print("read with a start date:", sum(1 for i in items if i["started"]))
    print("quarter-star ratings kept:", sorted({i["rating"] for i in items if i["rating"] and (i["rating"] * 100) % 50}))
    for title, why in report["skipped"][:10]:
        print("  skipped:", title, "-", why)

    if args.output:
        target = Path(args.output).resolve()
        if target.exists() and not (args.replace or args.merge):
            sys.exit(f"refusing to overwrite {target} without --replace or --merge")
        if args.merge and target.exists():
            existing = json.loads(target.read_text(encoding="utf-8"))
            base = existing.get("items", [])
            have = {item["id"] for item in base}
            keys = {(item["type"], item["title"].strip().lower()) for item in base}
            fresh = [item for item in items
                     if item["id"] not in have and (item["type"], item["title"].strip().lower()) not in keys]
            print(f"merge: {len(fresh)} new, {len(items) - len(fresh)} already present, {len(base)} kept")
            items = base + fresh
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({"version": 1, "updated": server.now_iso(), "items": items},
                                     ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("wrote", target, f"({len(items)} items)")


if __name__ == "__main__":
    main()
