-- Example queries. Change the value in quotes, then run with:
--   python db/run_query.py db/queries.sql
-- or open the database interactively (Python 3.12+):
--   python -m sqlite3 db/collieries.sqlite

-- 1. All photos of a given colliery.
--    Matches the main name or any other name, ignoring case,
--    so 'Mount Carmel Shaft' finds Alaska Colliery's photos too.
SELECT p.name AS place, ph.file_path, ph.title, ph.date_taken, ph.credit_text, ph.license_status
FROM places p
JOIN photo_places pp ON pp.place_id = p.id
JOIN photos ph       ON ph.id = pp.photo_id
WHERE p.name = 'Alaska Colliery' COLLATE NOCASE
   OR p.id IN (SELECT place_id FROM place_names WHERE name = 'Alaska Colliery' COLLATE NOCASE)
ORDER BY pp.is_primary DESC, ph.date_taken;

-- 2. All places on a given railroad, with how they were connected.
SELECT r.name AS railroad, p.name AS place, p.type, pr.relationship, pr.notes
FROM railroads r
JOIN place_railroads pr ON pr.railroad_id = r.id
JOIN places p           ON p.id = pr.place_id
WHERE r.name LIKE '%Reading%'          -- or an exact id: r.id = 'reading'
   OR r.alt_names LIKE '%Reading%'
ORDER BY p.name;

-- 3. Photos with no place assigned yet.
SELECT ph.id, ph.file_path, ph.title, ph.date_taken, ph.latitude, ph.longitude, ph.source_id
FROM photos ph
WHERE NOT EXISTS (SELECT 1 FROM photo_places pp WHERE pp.photo_id = ph.id)
ORDER BY ph.file_path;
