"""Shared helpers: open the database with foreign keys on and the schema loaded."""
import sqlite3
from pathlib import Path

DB_DIR = Path(__file__).resolve().parent
SITE_ROOT = DB_DIR.parent
DEFAULT_DB = DB_DIR / "collieries.sqlite"
SCHEMA = DB_DIR / "schema.sql"


def connect(db_path=DEFAULT_DB):
    """Open (or create) the database. Foreign keys are per connection in SQLite,
    so this must be used by every script rather than sqlite3.connect directly."""
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))  # every statement is IF NOT EXISTS
    return conn
