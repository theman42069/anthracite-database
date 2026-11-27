"""Company names from the colliery records, grouped so spelling variants become one company.

    python tools/companies.py            # prints the groups
Used by db/import_existing.py.
"""
import re

ABBREV = [(r"\bCo\.?(?=\s|$|,|\))", "Company"), (r"\bCorp\.?(?=\s|$|,|\))", "Corporation"),
          (r"\bThos\.", "Thomas")]


def clean(name):
    """Display name: strip a trailing '(note)' and tidy spaces. Returns (name, note)."""
    note = None
    m = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", name)
    if m:
        name, note = m.group(1), m.group(2)
    return re.sub(r"\s+", " ", name).strip(), note


def key(name):
    """Comparison key: case, punctuation, '&'/'and', 'Co.'/'Company' and initials spacing don't matter."""
    s, _ = clean(name)
    for pat, rep in ABBREV:
        s = re.sub(pat, rep, s)
    s = s.lower().replace("&", " and ")
    s = re.sub(r"(?<=\b[a-z])\.\s*(?=[a-z]\.)", ".", s)   # 'm. a.' -> 'm.a.'
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return " ".join(s.split())


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", key(name)).strip("-")[:60]


def display(variants):
    """Pick the variant to show: most used, then the one spelling out 'Company'."""
    best = sorted(variants.items(), key=lambda kv: (-kv[1], "Co." in kv[0], "&" in kv[0], len(kv[0])))
    return clean(best[0][0])[0]


if __name__ == "__main__":
    import json
    from collections import Counter, defaultdict
    from pathlib import Path
    feats = json.loads((Path(__file__).resolve().parents[2] / "anthracite-collieries/data/collieries.geojson")
                       .read_text(encoding="utf-8"))["features"]
    groups = defaultdict(Counter)
    for f in feats:
        for o in f["properties"].get("operators") or []:
            groups[key(o)][o] += 1
    for k, v in sorted(groups.items(), key=lambda kv: -sum(kv[1].values())):
        if len(v) > 1:
            print(display(v), "<=", dict(v))
    print(len(groups), "companies")
