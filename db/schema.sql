-- Anthracite colliery database: SQLite schema
-- Rules: every place, railroad, photo and death record cites a source;
-- unknown = NULL; never guess coordinates or dates.
--
-- Foreign keys are OFF by default in SQLite and the setting is per connection,
-- so every script that opens the database must run this too (common.connect does).
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- sources
CREATE TABLE IF NOT EXISTS sources (
    id            TEXT PRIMARY KEY,          -- short key, e.g. 'bell-1891', 'gnis-2021'
    citation      TEXT NOT NULL,
    url           TEXT,
    type          TEXT NOT NULL CHECK (type IN (
                      'BMSA folio', 'PA Mine Map Atlas', 'DEP report', 'Bell 1891',
                      'book', 'own fieldwork', 'other')),
    accessed_date TEXT CHECK (accessed_date IS NULL OR accessed_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

-- ---------------------------------------------------------------- places
CREATE TABLE IF NOT EXISTS places (
    id                      TEXT PRIMARY KEY,  -- same slug as the colliery map, e.g. 'alaska-colliery'
    name                    TEXT NOT NULL,     -- main display name
    type                    TEXT NOT NULL CHECK (type IN (
                                'colliery', 'breaker', 'shaft', 'slope', 'drift',
                                'patch town', 'culm bank', 'railroad station',
                                'village', 'locale', 'post office', 'mine',   -- GNIS feature classes
                                'other')),
    latitude                REAL,
    longitude               REAL,
    coordinate_source       TEXT,              -- how the point was found
    coordinate_confidence   TEXT NOT NULL DEFAULT 'unknown'
                                CHECK (coordinate_confidence IN ('exact', 'approximate', 'unknown')),
    municipality            TEXT,
    nearest_town            TEXT,              -- as recorded; not the same as the municipality
    county                  TEXT,
    field                   TEXT,              -- 'Northern', 'Eastern Middle', 'Western Middle', 'Southern'
    operators               TEXT,              -- separate with ' | ', oldest first
    status                  TEXT,              -- what is there now, free text
    status_tags             TEXT,              -- separate with ' | ', e.g. 'demolished | strip-mined'
    opened_year             INTEGER CHECK (opened_year IS NULL OR opened_year BETWEEN 1750 AND 2100),
    opened_year_approximate INTEGER NOT NULL DEFAULT 0 CHECK (opened_year_approximate IN (0, 1)),
    closed_year             INTEGER CHECK (closed_year IS NULL OR closed_year BETWEEN 1750 AND 2100),
    closed_year_approximate INTEGER NOT NULL DEFAULT 0 CHECK (closed_year_approximate IN (0, 1)),
    dates_note              TEXT,              -- how sure the years are, and why
    history_notes           TEXT,
    source_id               TEXT NOT NULL REFERENCES sources(id),  -- the main source; all of them in place_sources

    CHECK ((latitude IS NULL) = (longitude IS NULL)),
    CHECK (latitude  IS NULL OR latitude  BETWEEN 39.7 AND 42.3),     -- a box around Pennsylvania
    CHECK (longitude IS NULL OR longitude BETWEEN -80.6 AND -74.6),
    CHECK (latitude IS NOT NULL OR coordinate_confidence = 'unknown'),
    CHECK (opened_year IS NULL OR closed_year IS NULL OR closed_year >= opened_year),
    CHECK (opened_year IS NOT NULL OR opened_year_approximate = 0),
    CHECK (closed_year IS NOT NULL OR closed_year_approximate = 0)
);

-- Several names per place (Glen Burn = "Cameron Colliery" = "The Gap" ...).
CREATE TABLE IF NOT EXISTS place_names (
    place_id   TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    years_used TEXT,
    notes      TEXT,
    source_id  TEXT REFERENCES sources(id),
    PRIMARY KEY (place_id, name)
);

-- Every source a place cites (places.source_id is the main one and is listed here too).
CREATE TABLE IF NOT EXISTS place_sources (
    place_id  TEXT NOT NULL REFERENCES places(id)  ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    PRIMARY KEY (place_id, source_id)
);

-- Neighbouring or connected places, with why.
CREATE TABLE IF NOT EXISTS place_relations (
    place_id         TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    related_place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    note             TEXT,
    PRIMARY KEY (place_id, related_place_id)
);

-- ---------------------------------------------------------------- railroads
CREATE TABLE IF NOT EXISTS railroads (
    id             TEXT PRIMARY KEY,         -- e.g. 'lv'
    name           TEXT NOT NULL,
    alt_names      TEXT,                     -- separate with ' | '
    parent_company TEXT,
    years_operated TEXT,
    notes          TEXT,
    source_id      TEXT NOT NULL REFERENCES sources(id)
);

CREATE TABLE IF NOT EXISTS place_railroads (
    place_id     TEXT NOT NULL REFERENCES places(id)    ON DELETE CASCADE,
    railroad_id  TEXT NOT NULL REFERENCES railroads(id) ON DELETE CASCADE,
    relationship TEXT NOT NULL CHECK (relationship IN ('served by', 'owned by', 'sidings', 'spur')),
    notes        TEXT,
    PRIMARY KEY (place_id, railroad_id, relationship)
);

-- ---------------------------------------------------------------- photos
CREATE TABLE IF NOT EXISTS photos (
    id               INTEGER PRIMARY KEY,
    file_path        TEXT NOT NULL UNIQUE,   -- relative to the site root ('photos/x.jpg') or a full https URL
    title            TEXT,
    caption          TEXT,
    date_taken       TEXT CHECK (date_taken IS NULL OR
                         date_taken GLOB '[0-9][0-9][0-9][0-9]' OR
                         date_taken GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' OR
                         date_taken GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    date_approximate INTEGER NOT NULL DEFAULT 0 CHECK (date_approximate IN (0, 1)),
    photographer     TEXT,
    credit_text      TEXT,
    license_status   TEXT NOT NULL DEFAULT 'unknown'
                         CHECK (license_status IN ('own', 'public domain', 'open license', 'permission', 'unknown')),
    latitude         REAL,                   -- where the camera stood (EXIF), not the place
    longitude        REAL,
    source_id        TEXT NOT NULL REFERENCES sources(id),

    CHECK ((latitude IS NULL) = (longitude IS NULL)),
    CHECK (latitude  IS NULL OR latitude  BETWEEN -90  AND 90),
    CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

-- One photo can show several places. A photo with no row here has no place assigned.
CREATE TABLE IF NOT EXISTS photo_places (
    photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    place_id   TEXT    NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
    PRIMARY KEY (photo_id, place_id)
);

CREATE TABLE IF NOT EXISTS photo_railroads (
    photo_id    INTEGER NOT NULL REFERENCES photos(id)    ON DELETE CASCADE,
    railroad_id TEXT    NOT NULL REFERENCES railroads(id) ON DELETE CASCADE,
    PRIMARY KEY (photo_id, railroad_id)
);

-- ---------------------------------------------------------------- memorial
-- Men and boys killed at the collieries, as named in surviving records.
CREATE TABLE IF NOT EXISTS deaths (
    id            INTEGER PRIMARY KEY,
    date          TEXT CHECK (date IS NULL OR
                      date GLOB '[0-9][0-9][0-9][0-9]' OR
                      date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' OR
                      date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    name          TEXT NOT NULL,            -- spelled as in the source
    age           TEXT,                     -- as given
    job           TEXT,
    place_id      TEXT REFERENCES places(id),
    what_happened TEXT,
    notes         TEXT,
    source_id     TEXT NOT NULL REFERENCES sources(id)
);

-- Deaths a record counts but no source names.
CREATE TABLE IF NOT EXISTS unnamed_deaths (
    id       INTEGER PRIMARY KEY,
    date     TEXT,
    place_id TEXT REFERENCES places(id),
    notes    TEXT NOT NULL
);

-- ---------------------------------------------------------------- indexes
CREATE INDEX IF NOT EXISTS idx_places_name        ON places (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_places_type        ON places (type);
CREATE INDEX IF NOT EXISTS idx_place_names_name   ON place_names (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_railroads_name     ON railroads (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_places_latlon      ON places (latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_photos_latlon      ON photos (latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_photo_places_place ON photo_places (place_id);
CREATE INDEX IF NOT EXISTS idx_place_rr_railroad  ON place_railroads (railroad_id);
CREATE INDEX IF NOT EXISTS idx_photo_rr_railroad  ON photo_railroads (railroad_id);
CREATE INDEX IF NOT EXISTS idx_place_sources_src  ON place_sources (source_id);
CREATE INDEX IF NOT EXISTS idx_deaths_place       ON deaths (place_id);
CREATE INDEX IF NOT EXISTS idx_deaths_name        ON deaths (name COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_one_primary ON photo_places (photo_id) WHERE is_primary = 1;

-- ---------------------------------------------------------------- companies
-- The firms and people that ran the collieries, as named in the colliery records.
CREATE TABLE IF NOT EXISTS companies (
    id            TEXT PRIMARY KEY,         -- made from the name, e.g. 'lehigh-valley-coal-company'
    name          TEXT NOT NULL,
    note          TEXT,                     -- e.g. 'tour operator'
    wikipedia_url TEXT
);

-- Spellings of the same company found in the records.
CREATE TABLE IF NOT EXISTS company_names (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    PRIMARY KEY (company_id, name)
);

-- Which company ran which colliery. record_text is the colliery record's own words
-- about that operator (years, role), copied as written; the evidence is the place's sources.
CREATE TABLE IF NOT EXISTS place_companies (
    place_id    TEXT    NOT NULL REFERENCES places(id)    ON DELETE CASCADE,
    company_id  TEXT    NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    seq         INTEGER NOT NULL,           -- order in the record, oldest first
    record_text TEXT,
    PRIMARY KEY (place_id, company_id)
);

-- One fact per row, each with where it comes from: a source, or a colliery record.
CREATE TABLE IF NOT EXISTS company_facts (
    id                 INTEGER PRIMARY KEY,
    company_id         TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    label              TEXT NOT NULL,
    value              TEXT NOT NULL,
    related_company_id TEXT REFERENCES companies(id),
    railroad_id        TEXT REFERENCES railroads(id),
    source_id          TEXT REFERENCES sources(id),
    from_place_id      TEXT REFERENCES places(id),
    CHECK (source_id IS NOT NULL OR from_place_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_companies_name      ON companies (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_company_names_name  ON company_names (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_place_companies_co  ON place_companies (company_id);
CREATE INDEX IF NOT EXISTS idx_company_facts_co    ON company_facts (company_id);

-- ---------------------------------------------------------------- yearly figures, descriptions, officials
-- One row per colliery per year as printed in a state mine report table. row_text is the
-- table row as read (OCR), kept so every number can be checked against the page.
CREATE TABLE IF NOT EXISTS place_years (
    id               INTEGER PRIMARY KEY,
    place_id         TEXT    NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    year             INTEGER NOT NULL CHECK (year BETWEEN 1800 AND 2100),
    operator_text    TEXT,               -- operator as printed
    label            TEXT,               -- colliery or mine name as printed
    production_tons  INTEGER CHECK (production_tons IS NULL OR production_tons >= 0),
    days_worked      INTEGER CHECK (days_worked IS NULL OR days_worked BETWEEN 0 AND 366),
    employees        INTEGER CHECK (employees IS NULL OR employees >= 0),
    kind             TEXT,               -- 'deep', 'strip', 'washery', 'bank' when the table says
    source_id        TEXT    NOT NULL REFERENCES sources(id),
    page             TEXT,               -- printed page or scan leaf
    row_text         TEXT
);
-- A colliery as the inspector described it in a given year (public-domain report text).
CREATE TABLE IF NOT EXISTS place_descriptions (
    id        INTEGER PRIMARY KEY,
    place_id  TEXT    NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    year      INTEGER NOT NULL,
    text      TEXT    NOT NULL,
    source_id TEXT    NOT NULL REFERENCES sources(id)
);
-- Named officials (superintendents, foremen) tied to a colliery in a source.
CREATE TABLE IF NOT EXISTS place_officials (
    id        INTEGER PRIMARY KEY,
    place_id  TEXT    NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    year      INTEGER,
    name      TEXT    NOT NULL,
    role      TEXT    NOT NULL,
    context   TEXT,
    source_id TEXT    NOT NULL REFERENCES sources(id)
);
CREATE INDEX IF NOT EXISTS idx_place_years_place   ON place_years (place_id, year);
CREATE INDEX IF NOT EXISTS idx_place_desc_place    ON place_descriptions (place_id, year);
CREATE INDEX IF NOT EXISTS idx_place_officials     ON place_officials (place_id);
