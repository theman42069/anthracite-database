"""Run every statement in a .sql file and print the results as tables.

    python db/run_query.py db/queries.sql
"""
import argparse
import sqlite3
from pathlib import Path

from common import DEFAULT_DB, connect


def print_table(cur):
    cols = [d[0] for d in cur.description]
    rows = [["" if v is None else str(v) for v in r] for r in cur.fetchall()]
    widths = [min(60, max([len(c)] + [len(r[i]) for r in rows])) for i, c in enumerate(cols)]
    print("  ".join(c.ljust(w) for c, w in zip(cols, widths)))
    print("  ".join("-" * w for w in widths))
    for r in rows:
        print("  ".join(v[:w].ljust(w) for v, w in zip(r, widths)))
    print(f"({len(rows)} rows)\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("sql_file", type=Path)
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    args = ap.parse_args()

    conn = connect(args.db)
    statement = ""
    for line in args.sql_file.read_text(encoding="utf-8").splitlines(keepends=True):
        if line.lstrip().startswith("--") and not statement.strip():
            print(line.strip())                 # show the comment above each query
            continue
        statement += line
        if sqlite3.complete_statement(statement):
            print_table(conn.execute(statement))
            statement = ""


if __name__ == "__main__":
    main()
