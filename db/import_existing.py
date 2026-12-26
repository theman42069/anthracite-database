"""Build the database from everything gathered in the sibling projects.

    python db/import_existing.py              # builds db/collieries.sqlite (refuses to overwrite)
    python db/import_existing.py --replace    # rebuild from scratch

Reads, without changing them:
  ../anthracite-collieries/data/collieries.geojson   collieries, names, sources, photos, related places
  tools/database_only.json                           entries kept in this database but not on the map
  ../anthracite-collieries/data/memorial.json        deaths and unnamed deaths
  ../anthracite-railroads/data/railroads.json        railroad companies
  ../anthracite-railroads/data/lines.geojson         which railroad served which colliery
  ../colliery-research-map/data/places.json          GNIS villages, locales, post offices, mines

Nothing is guessed: a value missing in the source stays NULL. Every row that
can't be stored as-is (a broken link, a bad date) is skipped and listed at the end.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

from common import DEFAULT_DB, SITE_ROOT, connect

sys.path.insert(0, str(SITE_ROOT / "tools"))
import companies as co  # noqa: E402  (name grouping shared with tools/companies.py)

HOME = SITE_ROOT.parent
COLLIERIES = HOME / "anthracite-collieries" / "data"
RAILROADS = HOME / "anthracite-railroads" / "data"
RESEARCH = HOME / "colliery-research-map" / "data"

problems = []


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def slug(text, limit=60):
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:limit].rstrip("-") or "x"


# ------------------------------------------------------------ sources
class Sources:
    """Adds each distinct source once (same URL, or same title when there is no URL;
    curated sources with their own id are kept apart)."""

    def __init__(self, conn):
        self.conn, self.by_key, self.ids = conn, {}, set()

    @staticmethod
    def kind(title, url):
        t, u = title or "", url or ""
        if "BMSA" in t:
            return "BMSA folio"
        if "Mine Map Atlas" in t or "minemaps.psu.edu" in u:
            return "PA Mine Map Atlas"
        if re.search(r"\bPA DEP\b|Department of Environmental Protection", t) or "dep.state.pa.us" in u:
            return "DEP report"
        if "Bell" in t and "1891" in t:
            return "Bell 1891"
        return "other"

    def add(self, title, url=None, wanted_id=None, kind=None):
        title = (title or "").strip() or (url or "").strip()
        url = (url or "").strip() or None
        # A curated source (wanted_id) keeps its own citation, even when a colliery
        # record cites the same URL under a title of its own.
        key = f"id:{wanted_id}" if wanted_id else (url or title)
        if key in self.by_key:
            return self.by_key[key]
        sid = wanted_id or slug(title, 50)
        if sid in self.ids:
            sid = f"{sid[:42]}-{hashlib.md5(key.encode()).hexdigest()[:6]}"
        self.conn.execute("INSERT INTO sources (id, citation, url, type) VALUES (?, ?, ?, ?)",
                          (sid, title, url, kind or self.kind(title, url)))
        self.ids.add(sid)
        self.by_key[key] = sid
        return sid

    def add_any(self, s):
        """A source as the colliery data writes it: {title, url} or a plain string."""
        if isinstance(s, dict):
            return self.add(s.get("title"), s.get("url"))
        return self.add(str(s))


# ------------------------------------------------------------ collieries
def colliery_features():
    """The map's collieries, plus tools/database_only.json (entries and extra history kept off the map)."""
    features = load(COLLIERIES / "collieries.geojson")["features"]
    path = SITE_ROOT / "tools" / "database_only.json"
    if not path.exists():
        return features
    extra = load(path)
    by_id = {f["properties"]["id"]: f["properties"] for f in features}
    for f in extra["features"]:
        if f["properties"]["id"] in by_id:      # since added to the map, whose version wins
            print(f"note: {f['properties']['id']} is on the map now; database_only.json entry ignored")
        else:
            features.append(f)
    for a in extra["additions"]:
        p = by_id[a["id"]]
        p["history"] = f"{p.get('history') or ''} {a['history']}".strip()
        p["sources"] = (p.get("sources") or []) + a["sources"]
    return features


def import_collieries(conn, src):
    features = colliery_features()
    photo_count = 0
    relations = []
    for f in features:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"]
        source_ids = [src.add_any(s) for s in p.get("sources") or []]
        if not source_ids:
            problems.append(f"{p['id']}: no sources, so it can't be stored")
            continue
        operators = p.get("operators") or ([p["operator"]] if p.get("operator") else [])
        notes = [x for x in (
            f"Years active: {p['years_active']}" if p.get("years_active") else None,
            p.get("confidence"),
            p.get("opened_estimate_note"),
            p.get("closed_estimate_note"),
        ) if x]
        conn.execute("""
            INSERT INTO places (id, name, type, latitude, longitude, coordinate_source, coordinate_confidence,
                nearest_town, county, field, operators, status, status_tags,
                opened_year, opened_year_approximate, closed_year, closed_year_approximate,
                dates_note, history_notes, source_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
            p["id"], p["name"], p["type"], lat, lon,
            p.get("location_note"),
            # every pin was placed from georeferenced maps and none is field-verified
            "approximate" if p.get("location_note") else "unknown",
            p.get("nearest_town"), p.get("county"), p.get("field"),
            " | ".join(operators) or None,
            p.get("status"),
            " | ".join(p.get("status_tags") or []) or None,
            p.get("year_opened"), int(bool(p.get("opened_estimated")) and p.get("year_opened") is not None),
            p.get("year_closed"), int(bool(p.get("closed_estimated")) and p.get("year_closed") is not None),
            "\n".join(notes) or None,
            p.get("history"),
            source_ids[0],
        ))
        for sid in dict.fromkeys(source_ids):
            conn.execute("INSERT INTO place_sources VALUES (?, ?)", (p["id"], sid))
        for name in p.get("other_names") or []:
            conn.execute("INSERT OR IGNORE INTO place_names (place_id, name) VALUES (?, ?)", (p["id"], name))
        for r in p.get("related") or []:
            relations.append((p["id"], r["id"], r.get("note")))

        # photos: the 'photos' list, plus the older single photo_url field
        shots = [(ph.get("url"), ph.get("caption"), ph.get("credit")) for ph in p.get("photos") or []]
        if p.get("photo_url"):
            shots.insert(0, (p["photo_url"], p.get("photo_caption"), p.get("photo_credit")))
        for n, (url, caption, credit) in enumerate(shots):
            if not url:
                continue
            photo_id = add_photo(conn, src, url, caption, credit)
            # first photo of a place is its main one, unless another place already claimed it
            primary = n == 0 and not conn.execute(
                "SELECT 1 FROM photo_places WHERE photo_id = ? AND is_primary = 1", (photo_id,)).fetchone()
            conn.execute("INSERT OR IGNORE INTO photo_places (photo_id, place_id, is_primary) VALUES (?, ?, ?)",
                         (photo_id, p["id"], int(primary)))
            photo_count += 1

    for a, b, note in relations:
        if conn.execute("SELECT 1 FROM places WHERE id = ?", (b,)).fetchone():
            conn.execute("INSERT OR IGNORE INTO place_relations VALUES (?, ?, ?)", (a, b, note))
        else:
            problems.append(f"{a}: related place {b!r} is not in the data")
    return len(features), photo_count, len(relations)


def add_photo(conn, src, url, caption, credit):
    row = conn.execute("SELECT id FROM photos WHERE file_path = ?", (url,)).fetchone()
    if row:
        return row["id"]
    credit = (credit or "").strip() or None
    # The owner does not want "Found on Facebook" shown anywhere; keep the rest of the credit.
    untraced = bool(credit and re.search(r"Found on Facebook|Original source unknown", credit, re.I))
    if untraced:
        credit = re.sub(r"\s*Found on Facebook[;,]?\s*", " ", credit, flags=re.I)
        credit = re.sub(r"\s+", " ", credit).strip() or None
        if credit:
            credit = re.sub(r"original source unknown", "Original source unknown", credit, flags=re.I)
        if credit and not re.search(r"original source unknown", credit, re.I):
            credit = credit.rstrip(".") + ". Original source unknown."
        source_id = src.add("Original source unknown", wanted_id="source-unknown")
    elif credit:
        link = re.search(r"https?://[^\s)]+", credit)
        source_id = src.add(credit, link.group(0).rstrip(".,") if link else (url if url.startswith("http") else None))
    else:
        source_id = src.add("Source not recorded", wanted_id="not-recorded")
        problems.append(f"photo {url}: no credit recorded")
    license_status = "public domain" if credit and re.search(
        r"public domain|U\.S\. Government photograph", credit, re.I) else "unknown"
    cur = conn.execute("INSERT INTO photos (file_path, caption, credit_text, license_status, source_id) "
                       "VALUES (?, ?, ?, ?, ?)", (url, caption or None, credit, license_status, source_id))
    return cur.lastrowid


# ------------------------------------------------------------ memorial
def import_memorial(conn, src):
    m = load(COLLIERIES / "memorial.json")
    keys = {k: src.add(v.get("title"), v.get("url")) for k, v in m["sources"].items()}
    good = 0
    date_ok = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")
    for date, name, age, job, place_id, what, key, note in m["people"]:
        if key not in keys:
            problems.append(f"memorial {name} {date}: unknown source key {key!r}")
            continue
        if date and not date_ok.match(date):
            problems.append(f"memorial {name}: date {date!r} isn't YYYY, YYYY-MM or YYYY-MM-DD; stored as NULL with the date in notes")
            note = f"Date as recorded: {date}. {note}".strip()
            date = ""
        if place_id and not conn.execute("SELECT 1 FROM places WHERE id = ?", (place_id,)).fetchone():
            problems.append(f"memorial {name} {date}: colliery {place_id!r} is not in the data")
            continue
        conn.execute("INSERT INTO deaths (date, name, age, job, place_id, what_happened, notes, source_id) "
                     "VALUES (?,?,?,?,?,?,?,?)",
                     (date or None, name, age or None, job or None, place_id or None, what or None, note or None, keys[key]))
        good += 1
    for u in m.get("known_but_unnamed") or []:
        conn.execute("INSERT INTO unnamed_deaths (date, place_id, notes) VALUES (?, ?, ?)",
                     (u.get("date") or None, u.get("colliery") or None, u["text"]))
    return good, len(m.get("known_but_unnamed") or []), m


# ------------------------------------------------------------ railroads
def import_railroads(conn, src):
    companies = load(RAILROADS / "railroads.json")
    groups = companies.get("groups", {})
    lines = load(RAILROADS / "lines.geojson")["features"]

    # A company's source: a written source (history, report) from a line it owned,
    # falling back to the map/dataset a line was traced from.
    first_source = {}
    for written_only in (True, False):
        for f in lines:
            for o in f["properties"].get("owners") or []:
                for s in f["properties"].get("sources") or []:
                    if o["railroad"] in first_source:
                        break
                    if written_only and (s.get("sheet") or "OpenStreetMap" in (s.get("title") or "")):
                        continue
                    first_source[o["railroad"]] = s
    fallback = src.add("Anthracite Railroads companion map, railroad list (data/railroads.json)",
                       wanted_id="anthracite-railroads-list")

    n = 0
    for rid, r in companies["railroads"].items():
        if rid == "unknown":
            continue
        s = first_source.get(rid)
        conn.execute("INSERT INTO railroads (id, name, alt_names, notes, source_id) VALUES (?, ?, ?, ?, ?)", (
            rid, r["name"],
            r.get("short") if r.get("short") and r.get("short") != r["name"] else None,
            groups.get(r.get("group")),
            src.add(s.get("title"), s.get("url")) if s else fallback))
        n += 1

    links = {}
    for f in lines:
        p = f["properties"]
        rel = "spur" if p.get("kind") == "spur" else "served by"
        for cid in p.get("collieries") or []:
            if not conn.execute("SELECT 1 FROM places WHERE id = ?", (cid,)).fetchone():
                problems.append(f"line {p['id']}: colliery {cid!r} is not in the data")
                continue
            for o in p.get("owners") or []:
                if o["railroad"] == "unknown":
                    continue
                span = f"{o.get('from') or '?'}-{o.get('to') or ('now' if o is p['owners'][-1] else '?')}"
                links.setdefault((cid, o["railroad"], rel), []).append(f"{p['name']} ({span})")
    for (cid, rid, rel), notes in links.items():
        conn.execute("INSERT INTO place_railroads VALUES (?, ?, ?, ?)", (cid, rid, rel, "; ".join(dict.fromkeys(notes))))
    return n, len(links)


# ------------------------------------------------------------ companies
def import_companies(conn, src):
    """Operators named in the colliery records, linked to each colliery with the record's own words,
    plus the cited facts in tools/company_facts.json."""
    from collections import Counter, defaultdict
    features = colliery_features()
    variants, notes = defaultdict(Counter), {}
    for f in features:
        for o in f["properties"].get("operators") or []:
            variants[co.key(o)][o] += 1
            note = co.clean(o)[1]
            if note:
                notes[co.key(o)] = note
    ids = {}
    for k, v in variants.items():
        cid = co.slug(co.display(v))
        ids[k] = cid
        conn.execute("INSERT INTO companies (id, name, note) VALUES (?, ?, ?)", (cid, co.display(v), notes.get(k)))
        for name in v:
            conn.execute("INSERT OR IGNORE INTO company_names VALUES (?, ?)", (cid, co.clean(name)[0]))

    links = 0
    for f in features:
        p = f["properties"]
        segments = [s.strip() for s in re.split(r";\s*", p.get("operator") or "") if s.strip()]
        used = set()
        for seq, o in enumerate(p.get("operators") or []):
            k = co.key(o)
            text = None
            for i, seg in enumerate(segments):
                sk = co.key(seg)
                if i not in used and (sk.startswith(k) or (len(k.split()) > 1 and k in sk)):
                    used.add(i)
                    text = seg
                    break
            conn.execute("INSERT OR IGNORE INTO place_companies VALUES (?, ?, ?, ?)", (p["id"], ids[k], seq, text))
            links += 1

    facts = 0
    for fname in ("company_facts.json", "company_facts_books.json", "company_facts_reports.json"):
        path = SITE_ROOT / "tools" / fname
        if not path.exists():
            continue
        curated = load(path)
        sids = {k: src.add(v["citation"], v["url"], wanted_id=k, kind=v.get("type")) for k, v in curated["sources"].items()}
        for k, v in curated["sources"].items():
            conn.execute("UPDATE sources SET accessed_date = ? WHERE id = ?", (v.get("accessed"), sids[k]))
        for cid, c in curated["companies"].items():
            if not conn.execute("SELECT 1 FROM companies WHERE id = ?", (cid,)).fetchone():
                problems.append(f"{fname}: no company {cid!r} in the records")
                continue
            if c.get("wikipedia"):
                conn.execute("UPDATE companies SET wikipedia_url = ? WHERE id = ?", (c["wikipedia"], cid))
            for fact in c["facts"]:
                conn.execute("""INSERT INTO company_facts (company_id, label, value, related_company_id, railroad_id,
                                    source_id, from_place_id) VALUES (?,?,?,?,?,?,?)""", (
                    cid, fact["label"], fact["value"], fact.get("company"), fact.get("railroad"),
                    sids.get(fact.get("source")), fact.get("from_place")))
                facts += 1
    return len(ids), links, facts


# ------------------------------------------------------------ GNIS places
GNIS_TYPES = {"Village": "village", "Locale": "locale", "Post office": "post office", "Mine": "mine"}


def import_gnis(conn, src):
    sid = src.add("U.S. Geological Survey, Geographic Names Information System (GNIS), 2021 domestic names file",
                  "https://www.usgs.gov/tools/geographic-names-information-system-gnis", wanted_id="gnis-2021")
    used = set()
    added = no_coords = 0
    for name, kind, lat, lon in load(RESEARCH / "places.json"):
        base, _, gone = kind.partition(", ")
        if base not in GNIS_TYPES:
            problems.append(f"GNIS {name}: unknown type {kind!r}")
            continue
        pid = "gnis-" + slug(name, 50)
        k = 2
        while pid in used:
            pid = f"gnis-{slug(name, 50)}-{k}"
            k += 1
        used.add(pid)
        if not lat or not lon:            # 0,0 means GNIS has no point for it
            lat = lon = None
            no_coords += 1
        conn.execute("""INSERT INTO places (id, name, type, latitude, longitude, coordinate_source,
                            coordinate_confidence, status, source_id) VALUES (?,?,?,?,?,?,?,?,?)""", (
            pid, name, GNIS_TYPES[base], lat, lon,
            "GNIS primary point" if lat is not None else None,
            "approximate" if lat is not None else "unknown",
            "gone (GNIS historical feature)" if gone == "gone" else None, sid))
        conn.execute("INSERT INTO place_sources VALUES (?, ?)", (pid, sid))
        added += 1
    return added, no_coords


# ------------------------------------------------------------ report tables (yearly figures etc.)
def _curated_sources(conn, src, data):
    sids = {k: src.add(v["citation"], v.get("url"), wanted_id=k, kind=v.get("type")) for k, v in data["sources"].items()}
    for k, v in data["sources"].items():
        conn.execute("UPDATE sources SET accessed_date = ? WHERE id = ?", (v.get("accessed"), sids[k]))
    return sids


def _known_place(conn, pid, what):
    if conn.execute("SELECT 1 FROM places WHERE id = ?", (pid,)).fetchone():
        return True
    problems.append(f"{what}: no place {pid!r}")
    return False


def import_report_tables(conn, src):
    """tools/place_years.json, place_descriptions.json, place_officials.json."""
    counts = []
    for fname, table in (("place_years.json", "years"), ("place_descriptions.json", "desc"), ("place_officials.json", "off")):
        path = SITE_ROOT / "tools" / fname
        if not path.exists():
            counts.append(0)
            continue
        data = load(path)
        sids = _curated_sources(conn, src, data)
        n = 0
        for r in data["rows"]:
            if not _known_place(conn, r["place_id"], fname):
                continue
            if table == "years":
                page = r.get("page")
                if r.get("scan"):
                    page = f"{page} ({r['scan']})" if page else r["scan"]
                conn.execute("""INSERT INTO place_years (place_id, year, operator_text, label, production_tons, days_worked,
                                employees, kind, source_id, page, row_text) VALUES (?,?,?,?,?,?,?,?,?,?,?)""", (
                    r["place_id"], r["year"], r.get("operator"), r.get("label"), r.get("production_tons"),
                    r.get("days_worked"), r.get("employees"), r.get("kind"), sids[r["source"]], page, r.get("row_text")))
            elif table == "desc":
                conn.execute("INSERT INTO place_descriptions (place_id, year, text, source_id) VALUES (?,?,?,?)",
                             (r["place_id"], r["year"], r["text"], sids[r["source"]]))
            else:
                conn.execute("INSERT INTO place_officials (place_id, year, name, role, context, source_id) VALUES (?,?,?,?,?,?)",
                             (r["place_id"], r.get("year"), r["name"], r["role"], r.get("context"), sids[r["source"]]))
            n += 1
        counts.append(n)
    return tuple(counts)


def import_extra_photos(conn, src):
    """tools/extra_photos.json: public-domain or openly licensed photos found in archives."""
    path = SITE_ROOT / "tools" / "extra_photos.json"
    if not path.exists():
        return 0
    data = load(path)
    sids = _curated_sources(conn, src, data)
    n = 0
    for ph in data["photos"]:
        if conn.execute("SELECT 1 FROM photos WHERE file_path = ?", (ph["file"],)).fetchone():
            continue
        cur = conn.execute("""INSERT INTO photos (file_path, caption, date_taken, date_approximate, credit_text,
                              license_status, source_id) VALUES (?,?,?,?,?,?,?)""", (
            ph["file"], ph.get("caption"), ph.get("date"), 1 if ph.get("date_approximate") else 0,
            ph["credit"], ph["license_status"], sids[ph["source"]]))
        for i, pid in enumerate(ph["place_ids"]):
            if _known_place(conn, pid, "extra_photos.json"):
                conn.execute("INSERT OR IGNORE INTO photo_places (photo_id, place_id, is_primary) VALUES (?,?,0)",
                             (cur.lastrowid, pid))
        n += 1
    return n


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--replace", action="store_true", help="delete the existing database first")
    args = ap.parse_args()

    for folder in (COLLIERIES, RAILROADS, RESEARCH):
        if not folder.exists():
            sys.exit(f"Missing {folder}")
    if args.db.exists():
        if not args.replace:
            sys.exit(f"{args.db} already exists. Use --replace to rebuild it (edits made only in the database are lost).")
        args.db.unlink()

    conn = connect(args.db)
    with conn:
        src = Sources(conn)
        places, photos, rels = import_collieries(conn, src)
        print(f"collieries       {places:5} places, {photos} photo links, {rels} related-place links")
        deaths, unnamed, _ = import_memorial(conn, src)
        print(f"memorial         {deaths:5} deaths, {unnamed} unnamed-death notes")
        rr, links = import_railroads(conn, src)
        print(f"railroads        {rr:5} companies, {links} colliery-railroad links")
        cos, colinks, facts = import_companies(conn, src)
        print(f"companies        {cos:5} companies, {colinks} colliery links, {facts} cited facts")
        gnis, nocoord = import_gnis(conn, src)
        print(f"GNIS places      {gnis:5} places ({nocoord} without coordinates)")
        yrs, descs, offs = import_report_tables(conn, src)
        print(f"report tables    {yrs:5} colliery-years, {descs} descriptions, {offs} officials")
        xp = import_extra_photos(conn, src)
        print(f"extra photos     {xp:5}")
        print(f"sources          {len(src.ids):5}")
    if problems:
        print(f"\n{len(problems)} things were skipped or need a look:")
        for p in problems:
            print("  -", p)
    print(f"\nSaved to {args.db}")


if __name__ == "__main__":
    main()
