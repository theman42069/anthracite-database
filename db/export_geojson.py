"""Export the database for the website.

    python db/export_geojson.py
    python db/export_geojson.py --cleared-only

Writes two files into data/:
  places.geojson  every place as a GeoJSON Feature, with its names, railroads and
                  photos (for the map markers). Places with no coordinates get
                  "geometry": null, which GeoJSON allows, so they are still listed.
  records.json    sources, railroads, all photos, deaths and unnamed deaths.

NULL values are written as null; nothing is filled in.
--cleared-only leaves out photos whose license_status is 'unknown'.
"""
import argparse
import json
from pathlib import Path

from common import DEFAULT_DB, SITE_ROOT, connect


def rows(conn, sql, *args):
    return [dict(r) for r in conn.execute(sql, args)]


def group(items, key):
    out = {}
    for it in items:
        out.setdefault(it.pop(key), []).append(it)
    return out


def companies_export(conn):
    names = group(rows(conn, "SELECT company_id, name FROM company_names ORDER BY name"), "company_id")
    links = group(rows(conn, "SELECT company_id, place_id, seq, record_text FROM place_companies ORDER BY place_id"), "company_id")
    facts = group(rows(conn, """SELECT company_id, label, value, related_company_id, railroad_id, source_id, from_place_id
                                FROM company_facts ORDER BY id"""), "company_id")
    # facts that mention a company, shown on that company's page too
    mentioned = group(rows(conn, """SELECT related_company_id AS rc, company_id AS about, label, value, source_id, from_place_id
                                    FROM company_facts WHERE related_company_id IS NOT NULL"""), "rc")
    out = []
    for c in rows(conn, "SELECT * FROM companies ORDER BY name"):
        c["names"] = [n["name"] for n in names.get(c["id"], []) if n["name"] != c["name"]]
        c["places"] = links.get(c["id"], [])
        c["facts"] = facts.get(c["id"], [])
        c["mentioned_in"] = mentioned.get(c["id"], [])
        out.append(c)
    return out


DOWNLOADS = {
    "collieries.csv": """SELECT id, name, type, county, municipality, nearest_town, opened_year, closed_year, latitude, longitude,
                                coordinate_confidence, status FROM places WHERE type IN ('colliery','breaker','shaft') ORDER BY name""",
    "places_all.csv": """SELECT id, name, type, county, municipality, latitude, longitude, opened_year, closed_year FROM places ORDER BY name""",
    "colliery_years.csv": """SELECT y.place_id, p.name AS colliery, y.year, y.operator_text, y.production_tons, y.days_worked,
                                    y.employees, y.kind, s.citation AS source, y.page FROM place_years y
                             JOIN places p ON p.id = y.place_id JOIN sources s ON s.id = y.source_id ORDER BY p.name, y.year""",
    "companies.csv": """SELECT c.id, c.name, group_concat(p.name, '; ') AS collieries FROM companies c
                        LEFT JOIN place_companies pc ON pc.company_id = c.id LEFT JOIN places p ON p.id = pc.place_id
                        GROUP BY c.id ORDER BY c.name""",
    "company_facts.csv": """SELECT c.name AS company, f.label, f.value, s.citation AS source, s.url
                            FROM company_facts f JOIN companies c ON c.id = f.company_id
                            LEFT JOIN sources s ON s.id = f.source_id ORDER BY c.name, f.id""",
    "deaths.csv": """SELECT d.date, d.name, d.age, d.job, p.name AS colliery, d.what_happened, d.notes, s.citation AS source
                     FROM deaths d JOIN places p ON p.id = d.place_id JOIN sources s ON s.id = d.source_id ORDER BY d.date""",
    "photos.csv": """SELECT ph.file_path, ph.caption, ph.date_taken, ph.credit_text, ph.license_status, s.citation AS source, s.url
                     FROM photos ph JOIN sources s ON s.id = ph.source_id ORDER BY ph.file_path""",
    "sources.csv": "SELECT id, citation, url, type, accessed_date FROM sources ORDER BY citation",
}


def write_downloads(conn, folder):
    import csv
    folder.mkdir(parents=True, exist_ok=True)
    for name, sql in DOWNLOADS.items():
        cur = conn.execute(sql)
        with open(folder / name, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow([d[0] for d in cur.description])
            w.writerows(cur)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--out", type=Path, default=SITE_ROOT / "data")
    ap.add_argument("--cleared-only", action="store_true", help="skip photos with license_status 'unknown'")
    args = ap.parse_args()
    conn = connect(args.db)
    photo_filter = "WHERE ph.license_status <> 'unknown'" if args.cleared_only else ""

    names = group(rows(conn, "SELECT place_id, name FROM place_names ORDER BY name"), "place_id")
    sources = group(rows(conn, "SELECT place_id, source_id FROM place_sources ORDER BY rowid"), "place_id")
    related = group(rows(conn, """SELECT r.place_id, r.related_place_id AS id, p.name, r.note
                                  FROM place_relations r JOIN places p ON p.id = r.related_place_id"""), "place_id")
    railroads = group(rows(conn, """SELECT pr.place_id, r.id, r.name, pr.relationship, pr.notes
                                    FROM place_railroads pr JOIN railroads r ON r.id = pr.railroad_id
                                    ORDER BY r.name"""), "place_id")
    photos = group(rows(conn, f"""SELECT pp.place_id, ph.id, pp.is_primary AS "primary"
                                  FROM photo_places pp JOIN photos ph ON ph.id = pp.photo_id {photo_filter}
                                  ORDER BY pp.is_primary DESC, ph.id"""), "place_id")
    place_cos = group(rows(conn, """SELECT pc.place_id, c.id, c.name, pc.record_text FROM place_companies pc
                                    JOIN companies c ON c.id = pc.company_id ORDER BY pc.place_id, pc.seq"""), "place_id")
    deaths = {r["place_id"]: r["n"] for r in conn.execute(
        "SELECT place_id, count(*) AS n FROM deaths GROUP BY place_id")}

    features = []
    for p in rows(conn, "SELECT * FROM places ORDER BY name"):
        pid = p["id"]
        geom = None if p["latitude"] is None else {"type": "Point", "coordinates": [p["longitude"], p["latitude"]]}
        props = {k: v for k, v in p.items() if k not in ("latitude", "longitude")}
        props["opened_year_approximate"] = bool(props["opened_year_approximate"])
        props["closed_year_approximate"] = bool(props["closed_year_approximate"])
        props["operators"] = props["operators"].split(" | ") if props["operators"] else []
        props["status_tags"] = props["status_tags"].split(" | ") if props["status_tags"] else []
        props["other_names"] = [n["name"] for n in names.get(pid, [])]
        props["source_ids"] = [s["source_id"] for s in sources.get(pid, [])]
        props["related"] = related.get(pid, [])
        props["railroads"] = railroads.get(pid, [])
        props["photos"] = [{"id": ph["id"], "primary": bool(ph["primary"])} for ph in photos.get(pid, [])]
        props["death_count"] = deaths.get(pid, 0)
        props["companies"] = place_cos.get(pid, [])
        features.append({"type": "Feature", "geometry": geom, "properties": props})

    photo_places = group(rows(conn, "SELECT photo_id, place_id FROM photo_places"), "photo_id")
    photo_rr = group(rows(conn, "SELECT photo_id, railroad_id FROM photo_railroads"), "photo_id")
    all_photos = rows(conn, f"SELECT ph.* FROM photos ph {photo_filter} ORDER BY ph.file_path")
    for ph in all_photos:
        ph["date_approximate"] = bool(ph["date_approximate"])
        ph["place_ids"] = [x["place_id"] for x in photo_places.get(ph["id"], [])]
        ph["railroad_ids"] = [x["railroad_id"] for x in photo_rr.get(ph["id"], [])]

    records = {
        "sources": rows(conn, """
            SELECT s.*,
              (SELECT count(*) FROM place_sources x WHERE x.source_id = s.id) AS place_count,
              (SELECT count(*) FROM photos x WHERE x.source_id = s.id) AS photo_count,
              (SELECT count(*) FROM deaths x WHERE x.source_id = s.id) AS death_count,
              (SELECT count(*) FROM railroads x WHERE x.source_id = s.id) AS railroad_count
            FROM sources s ORDER BY s.citation"""),
        "railroads": rows(conn, "SELECT * FROM railroads ORDER BY name"),
        "photos": all_photos,
        # compact rows: [date, name, age, job, place_id, what_happened, notes, source_id, id]
        "deaths_columns": ["date", "name", "age", "job", "place_id", "what_happened", "notes", "source_id", "id"],
        "deaths": [list(r) for r in conn.execute(
            "SELECT date, name, age, job, place_id, what_happened, notes, source_id, id FROM deaths ORDER BY date, name")],
        "unnamed_deaths": rows(conn, "SELECT date, place_id, notes FROM unnamed_deaths ORDER BY date"),
        "companies": companies_export(conn),
        # compact rows: [place_id, year, production_tons, days_worked, employees, operator_text, source_id, page, row_text, kind]
        "years_columns": ["place_id", "year", "production_tons", "days_worked", "employees", "operator_text",
                          "source_id", "page", "row_text", "kind"],
        "years": [list(r) for r in conn.execute(
            """SELECT place_id, year, production_tons, days_worked, employees, operator_text, source_id, page, row_text, kind
               FROM place_years ORDER BY place_id, year, id""")],
        "descriptions": rows(conn, "SELECT place_id, year, text, source_id FROM place_descriptions ORDER BY place_id, year"),
        "officials": rows(conn, "SELECT place_id, year, name, role, context, source_id FROM place_officials ORDER BY place_id, year"),
    }

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "places.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8")
    (args.out / "records.json").write_text(
        json.dumps(records, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    write_downloads(conn, args.out / "downloads")
    mapped = sum(1 for f in features if f["geometry"])
    print(f"Wrote {len(features)} places ({mapped} on the map, {len(features) - mapped} without coordinates), "
          f"{len(all_photos)} photos, {len(records['companies'])} companies, {len(records['deaths'])} deaths, {len(records['sources'])} sources "
          f"to {args.out}")


if __name__ == "__main__":
    main()
