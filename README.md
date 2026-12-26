# Anthracite Colliery Database

A standalone site and SQLite database of what has been gathered about Pennsylvania's
anthracite collieries: places and their other names, railroads, photos, memorial
records and sources. A companion to the
[Anthracite Collieries of Pennsylvania](https://anthracite-history.github.io/anthracite-collieries/) map.

Rules: every place, photo, railroad and death record cites a source; unknown values
are NULL; coordinates and dates are never guessed (estimated years are flagged).

## View it

    powershell -ExecutionPolicy Bypass -File serve.ps1 -Port 8004

then open http://localhost:8004. (Opening `index.html` as a file won't load the data.)

## Layout

| Path | What |
| --- | --- |
| `index.html`, `css/`, `js/app.js` | The site: Places (map + search), Photos, Memorial, Railroads, Sources, About |
| `data/places.geojson`, `data/records.json` | What the site reads; written by `db/export_geojson.py` |
| `photos/` | Photo files (copied from the collieries map) |
| `db/collieries.sqlite` | The database |
| `db/schema.sql` | Tables, checks and indexes |
| `db/import_existing.py` | Builds the database from the three sibling projects |
| `db/import_csv.py` + `db/sample_csv/` | Adds or updates rows from CSV files |
| `db/scan_photos.py` | Adds new photos from a folder, with EXIF date and GPS |
| `db/export_geojson.py` | Writes `data/` for the site |
| `db/queries.sql`, `db/run_query.py` | Example queries |
| `tools/companies.py` | Groups operator name spellings into one company each |
| `tools/company_facts_reports.json` | Company facts from the yearly state mine reports (1870-1969), an 1866 coal book, Pottsville directories, trade journals and newspapers, all archive.org scans; same format |
| `tools/company_facts_books.json` | Company facts from county histories (archive.org scans) and archive finding aids, same format |
| `tools/company_facts.json` | Hand-checked company facts, one per row, each with its source (web pages fetched with Scrapling, plain HTTP) or the colliery record it is stated in |

All scripts are Python 3 standard library only.

## Rebuild everything

    python db/import_existing.py --replace
    python db/export_geojson.py

`import_existing.py` reads, without changing them:

- `../anthracite-collieries/data/collieries.geojson` and `memorial.json`
- `../anthracite-railroads/data/railroads.json` and `lines.geojson`
- `../colliery-research-map/data/places.json` (GNIS places)
- `tools/database_only.json`: entries and extra history kept in this database but not on the map

`--replace` starts from an empty database, so rows added only through CSV or
`scan_photos.py` are lost. Re-run those afterwards, or make the change in the
source project instead.

## Add things

    python db/import_csv.py my_csv_folder
    python db/scan_photos.py photos/new --source <source id> --no-dates --dry-run
    python db/export_geojson.py

`scan_photos.py` reads EXIF DateTimeOriginal, which for a scan of an old print is the
date of the scan, so use `--no-dates` for scans.

## Queries

    python db/run_query.py db/queries.sql
    python -m sqlite3 db/collieries.sqlite      # interactive, Python 3.12+
