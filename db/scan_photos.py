"""Scan a photos folder and add a row for each new image, filled from EXIF.

    python db/scan_photos.py photos --source fb-photos
    python db/scan_photos.py photos --source own-fieldwork-2026 --dry-run

Only file_path, date_taken and latitude/longitude come from the file. Everything
else (title, caption, credit, license, place) stays NULL or its default
for you to fill in later. Photos already in the database are skipped, so
running it again never overwrites your edits.

--source is required because every photo must cite a source; it must already
exist in the sources table.

Dates: only EXIF DateTimeOriginal is used (not the file's modified time).
For a scan of an old print, that is the date of the SCAN, not the photo,
so use --no-dates for folders of scans.

Reads EXIF from JPEG, WebP, PNG and TIFF using the standard library only.
"""
import argparse
import struct
import sys
from pathlib import Path

from common import DEFAULT_DB, SITE_ROOT, connect

EXTENSIONS = {".jpg", ".jpeg", ".webp", ".png", ".tif", ".tiff"}

TAG_EXIF_IFD = 0x8769
TAG_GPS_IFD = 0x8825
TAG_DATETIME_ORIGINAL = 0x9003
GPS_LAT_REF, GPS_LAT, GPS_LON_REF, GPS_LON = 1, 2, 3, 4


# ------------------------------------------------------------ find the EXIF block
def exif_block(path):
    """Return the raw TIFF-format EXIF bytes from an image, or None."""
    data = path.read_bytes()
    if data[:2] == b"\xff\xd8":                                   # JPEG: APP1 "Exif\0\0"
        i = 2
        while i + 4 <= len(data) and data[i] == 0xFF:
            marker = data[i + 1]
            if marker in (0xD9, 0xDA):                           # end of image / start of scan
                break
            size = struct.unpack(">H", data[i + 2:i + 4])[0]
            seg = data[i + 4:i + 2 + size]
            if marker == 0xE1 and seg[:6] == b"Exif\x00\x00":
                return seg[6:]
            i += 2 + size
        return None
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":              # WebP: "EXIF" chunk
        i = 12
        while i + 8 <= len(data):
            fourcc, size = data[i:i + 4], struct.unpack("<I", data[i + 4:i + 8])[0]
            if fourcc == b"EXIF":
                chunk = data[i + 8:i + 8 + size]
                return chunk[6:] if chunk[:6] == b"Exif\x00\x00" else chunk
            i += 8 + size + (size & 1)
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":                            # PNG: "eXIf" chunk
        i = 8
        while i + 8 <= len(data):
            size, ctype = struct.unpack(">I", data[i:i + 4])[0], data[i + 4:i + 8]
            if ctype == b"eXIf":
                return data[i + 8:i + 8 + size]
            i += 12 + size
        return None
    if data[:4] in (b"II*\x00", b"MM\x00*"):                       # TIFF is itself the format
        return data
    return None


# ------------------------------------------------------------ read TIFF tags
TYPE_SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}


def read_ifd(tiff, offset, endian):
    """Return {tag: value} for one IFD. Only the types EXIF dates and GPS use are decoded."""
    tags = {}
    if offset + 2 > len(tiff):
        return tags
    (count,) = struct.unpack(endian + "H", tiff[offset:offset + 2])
    for n in range(count):
        e = offset + 2 + n * 12
        if e + 12 > len(tiff):
            break
        tag, typ, num = struct.unpack(endian + "HHI", tiff[e:e + 8])
        size = TYPE_SIZES.get(typ, 1) * num
        raw = tiff[e + 8:e + 12] if size <= 4 else tiff[
            struct.unpack(endian + "I", tiff[e + 8:e + 12])[0]:][:size]
        if typ == 2:                                              # ASCII
            tags[tag] = raw[:num].split(b"\x00")[0].decode("ascii", "replace").strip()
        elif typ == 3:
            tags[tag] = struct.unpack(endian + "H" * num, raw[:2 * num])
        elif typ == 4:
            tags[tag] = struct.unpack(endian + "I" * num, raw[:4 * num])
        elif typ == 5:                                            # unsigned rational
            nums = struct.unpack(endian + "I" * (2 * num), raw[:8 * num])
            tags[tag] = tuple(nums[k] / nums[k + 1] if nums[k + 1] else None for k in range(0, len(nums), 2))
    return tags


def parse_exif(tiff):
    """Return (date 'YYYY-MM-DD' or None, lat or None, lon or None)."""
    endian = "<" if tiff[:2] == b"II" else ">"
    (ifd0_offset,) = struct.unpack(endian + "I", tiff[4:8])
    ifd0 = read_ifd(tiff, ifd0_offset, endian)

    date = None
    if TAG_EXIF_IFD in ifd0:
        exif = read_ifd(tiff, ifd0[TAG_EXIF_IFD][0], endian)
        stamp = exif.get(TAG_DATETIME_ORIGINAL, "")             # 'YYYY:MM:DD HH:MM:SS'
        ymd = stamp[:10].replace(":", "-")
        if len(ymd) == 10 and ymd[:4].isdigit() and ymd[5:7].isdigit() and ymd[8:].isdigit() \
                and ymd != "0000-00-00":
            date = ymd

    lat = lon = None
    if TAG_GPS_IFD in ifd0:
        gps = read_ifd(tiff, ifd0[TAG_GPS_IFD][0], endian)

        def degrees(dms, ref):
            if not dms or len(dms) != 3 or None in dms:
                return None
            value = dms[0] + dms[1] / 60 + dms[2] / 3600
            return -value if ref in ("S", "W") else value

        lat = degrees(gps.get(GPS_LAT), gps.get(GPS_LAT_REF))
        lon = degrees(gps.get(GPS_LON), gps.get(GPS_LON_REF))
        if lat is None or lon is None or (lat == 0 and lon == 0):  # 0,0 is a blank GPS fix
            lat = lon = None
        else:
            lat, lon = round(lat, 6), round(lon, 6)
    return date, lat, lon


def read_photo(path):
    try:
        block = exif_block(path)
        return parse_exif(block) if block and len(block) >= 8 else (None, None, None)
    except (struct.error, IndexError, ValueError) as e:      # damaged EXIF: keep the photo, skip the data
        print(f"  warning: could not read EXIF in {path.name} ({e})")
        return None, None, None


# ------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    ap.add_argument("--source", required=True, help="sources.id that all these photos cite")
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--root", type=Path, default=SITE_ROOT,
                    help="file_path is stored relative to this folder (default: the site root)")
    ap.add_argument("--no-dates", action="store_true", help="ignore EXIF dates (use for scans of old prints)")
    ap.add_argument("--dry-run", action="store_true", help="show what would be added, save nothing")
    args = ap.parse_args()

    conn = connect(args.db)
    if not conn.execute("SELECT 1 FROM sources WHERE id = ?", (args.source,)).fetchone():
        sys.exit(f"No source with id {args.source!r}. Add it to sources first (import_csv.py).")

    root = args.root.resolve()
    added = skipped = with_date = with_gps = 0
    with conn:
        for path in sorted(p for p in args.folder.rglob("*") if p.suffix.lower() in EXTENSIONS):
            try:
                rel = path.resolve().relative_to(root).as_posix()
            except ValueError:
                sys.exit(f"{path} is not inside --root {root}")
            if conn.execute("SELECT 1 FROM photos WHERE file_path = ?", (rel,)).fetchone():
                skipped += 1
                continue
            date, lat, lon = read_photo(path)
            if args.no_dates:
                date = None
            with_date += date is not None
            with_gps += lat is not None
            added += 1
            print(f"  + {rel:55} date={date or '-':10} gps={'%s,%s' % (lat, lon) if lat is not None else '-'}")
            if not args.dry_run:
                conn.execute(
                    "INSERT INTO photos (file_path, date_taken, latitude, longitude, source_id) VALUES (?, ?, ?, ?, ?)",
                    (rel, date, lat, lon, args.source))
        if args.dry_run:
            conn.rollback()

    verb = "Would add" if args.dry_run else "Added"
    print(f"{verb} {added} photos ({with_date} with a date, {with_gps} with GPS); "
          f"{skipped} already in the database.")


if __name__ == "__main__":
    main()
