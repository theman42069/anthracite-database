"""Import CSV files into the database.

    python db/import_csv.py db/sample_csv
    python db/import_csv.py my_csvs --db db/collieries.sqlite

Reads any of these files found in the folder, in this order (parents first):
    sources, places, place_names, place_sources, place_relations, railroads,
    place_railroads, photos, photo_places, photo_railroads, deaths, unnamed_deaths  (.csv)

- Headers must match the column names in schema.sql; columns may be left out.
- An empty cell is stored as NULL (or the column's default, e.g. 'unknown').
- Rows already in the database are updated, not duplicated.
- photo_places.csv and photo_railroads.csv name photos by photo_file_path,
  since photo ids are numbers the database assigns.
- Everything is one transaction: any bad row stops the import and nothing is saved.
"""
import argparse
import csv
import sqlite3
import sys
from pathlib import Path

from common import DEFAULT_DB, connect

# table -> columns that identify a row (used to update instead of duplicate)
TABLES = {
    "sources": ["id"],
    "places": ["id"],
    "place_names": ["place_id", "name"],
    "place_sources": ["place_id", "source_id"],
    "place_relations": ["place_id", "related_place_id"],
    "railroads": ["id"],
    "place_railroads": ["place_id", "railroad_id", "relationship"],
    "photos": ["file_path"],
    "photo_places": ["photo_id", "place_id"],
    "photo_railroads": ["photo_id", "railroad_id"],
    "deaths": ["id"],
    "unnamed_deaths": ["id"],
}

# empty cell -> this value instead of NULL, for NOT NULL columns with a default
DEFAULTS = {
    ("places", "coordinate_confidence"): "unknown",
    ("places", "opened_year_approximate"): 0,
    ("places", "closed_year_approximate"): 0,
    ("photos", "date_approximate"): 0,
    ("photos", "license_status"): "unknown",
    ("photo_places", "is_primary"): 0,
}


class CsvError(Exception):
    pass


def table_columns(conn, table):
    return [r["name"] for r in conn.execute(f"PRAGMA table_info({table})")]


def photo_id(conn, file_path):
    row = conn.execute("SELECT id FROM photos WHERE file_path = ?", (file_path,)).fetchone()
    if row is None:
        raise CsvError(f"no photo with file_path {file_path!r} (import photos.csv or scan the folder first)")
    return row["id"]


def import_file(conn, table, path):
    allowed = set(table_columns(conn, table))
    key = TABLES[table]
    count = 0
    with open(path, newline="", encoding="utf-8-sig") as f:  # -sig: tolerate Excel's BOM
        reader = csv.DictReader(f)
        headers = [h.strip() for h in (reader.fieldnames or [])]
        reader.fieldnames = headers
        if "photo_id" in key:
            allowed = (allowed - {"photo_id"}) | {"photo_file_path"}
        unknown = [h for h in headers if h not in allowed]
        if unknown:
            raise CsvError(f"{path.name}: unknown column(s) {unknown}; expected some of {sorted(allowed)}")

        for line, raw in enumerate(reader, start=2):  # line 1 is the header
            row = {}
            for col, val in raw.items():
                val = (val or "").strip()
                if col == "photo_file_path":
                    col, val = "photo_id", photo_id(conn, val) if val else None
                elif val == "":
                    val = DEFAULTS.get((table, col))
                row[col] = val

            cols = list(row)
            updates = [c for c in cols if c not in key]
            sql = (f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) "
                   f"ON CONFLICT ({', '.join(key)}) DO "
                   + (f"UPDATE SET {', '.join(f'{c} = excluded.{c}' for c in updates)}" if updates else "NOTHING"))
            try:
                conn.execute(sql, list(row.values()))
            except sqlite3.Error as e:
                raise CsvError(f"{path.name} line {line}: {e}\n    row: {raw}") from None
            count += 1
    return count


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path, help="folder holding the CSV files")
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    args = ap.parse_args()

    conn = connect(args.db)
    found = False
    try:
        with conn:  # commits on success, rolls back on any exception
            for table in TABLES:
                path = args.folder / f"{table}.csv"
                if path.exists():
                    found = True
                    print(f"{table:16} {import_file(conn, table, path):5} rows")
    except CsvError as e:
        sys.exit(f"Import stopped, nothing saved.\n{e}")
    if not found:
        sys.exit(f"No CSV files named after tables found in {args.folder}")
    print(f"Saved to {args.db}")


if __name__ == "__main__":
    main()
