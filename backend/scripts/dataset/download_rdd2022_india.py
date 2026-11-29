"""
Download the India subset of RDD2022 to the Windows Desktop (or any folder) for CIVITRACE.

Source (official mirror listed in https://github.com/sekilab/RoadDamageDetector):
  Figshare DOI 10.6084/m9.figshare.21431547 — "RDD2022 - The multi-national Road Damage Dataset released through CRDDC'2022"
  The official per-country S3 links in the README currently return HTTP 403, and Figshare only hosts the full 13.2 GB archive.
  The Figshare ZIP contains one stored ZIP per country. This script reads the remote central directory with HTTP range
  requests and downloads ONLY RDD2022/India.zip (526.7 MB = the README's "502.3 MB"), verifies its CRC-32, then extracts
  it locally with path-traversal protection. Nothing outside the India subset is downloaded.

Licences: README states images are CC BY-SA 4.0; the Figshare record states CC BY 4.0. Attribution is required either way.
Cite: Arya, D., Maeda, H., Ghosh, S. K., Toshniwal, D., Sekimoto, Y. (2024). RDD2022: A multi-national image dataset for
automatic road damage detection. Geoscience Data Journal, 11(4), 846-862.

Usage:  python download_rdd2022_india.py [--dest DIR] [--limit N]
  --limit N  download only the first N train images (+ their annotations) for a small demo subset.
Safe to re-run: files that already exist with the right size are skipped.
"""
import argparse, ctypes, datetime, hashlib, io, json, os, shutil, sys, time, urllib.request, zipfile, zlib
from ctypes import wintypes

ARTICLE_API = "https://api.figshare.com/v2/articles/21431547"
ARCHIVE_NAME = "RDD2022_released_through_CRDDC2022.zip"
INNER = "RDD2022/India.zip"  # stored (uncompressed) per-country archive inside the Figshare ZIP
UA = "CIVITRACE-dataset-tool/1.0 (+https://github.com/sekilab/RoadDamageDetector)"


def desktop_dir():
    """Actual Desktop folder (handles OneDrive-redirected Desktops) without hardcoding the user name."""
    if os.name == "nt":
        class GUID(ctypes.Structure):
            _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]
        fid = GUID(0xB4BFCC3A, 0xDB2C, 0x424C, (ctypes.c_ubyte * 8)(0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41))  # FOLDERID_Desktop
        p = ctypes.c_wchar_p()
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(fid), 0, None, ctypes.byref(p)) == 0:
            path = p.value
            ctypes.windll.ole32.CoTaskMemFree(p)
            return path
    return os.path.join(os.path.expanduser("~"), "Desktop")


def figshare_file():
    req = urllib.request.Request(ARTICLE_API, headers={"User-Agent": UA})
    art = json.load(urllib.request.urlopen(req, timeout=60))
    f = next(x for x in art["files"] if x["name"] == ARCHIVE_NAME)
    return art, f


class HttpRangeFile(io.RawIOBase):
    """Seekable read-only file over HTTP Range requests, with a read-ahead block cache and retries."""

    def __init__(self, resolve, size, block=4 * 1024 * 1024):
        self.resolve, self.url, self.size, self.block, self.pos = resolve, resolve(), size, block, 0
        self.cache_start, self.cache = -1, b""
        self.bytes_fetched = 0

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def _fetch(self, start, end):
        for attempt in range(6):
            try:
                req = urllib.request.Request(self.url, headers={"Range": f"bytes={start}-{end}", "User-Agent": UA})
                with urllib.request.urlopen(req, timeout=120) as r:
                    if r.status != 206:
                        raise IOError(f"server ignored Range (HTTP {r.status})")
                    data = r.read()
                    self.bytes_fetched += len(data)
                    return data
            except Exception as e:  # network errors, expired signed URLs: re-resolve and retry with backoff
                if attempt == 5:
                    raise
                if getattr(e, "code", None) in (401, 403):
                    self.url = self.resolve()
                time.sleep(2 * (attempt + 1))
                print(f"\n  retrying range {start}-{end} after error: {e}", flush=True)

    def read(self, n=-1):
        if n is None or n < 0:
            n = self.size - self.pos
        n = max(0, min(n, self.size - self.pos))
        out = bytearray()
        while n > 0:
            if not (self.cache_start <= self.pos < self.cache_start + len(self.cache)):
                start = self.pos
                end = min(self.size - 1, start + max(self.block, n) - 1)
                self.cache, self.cache_start = self._fetch(start, end), start
            off = self.pos - self.cache_start
            chunk = self.cache[off: off + n]
            out += chunk
            self.pos += len(chunk)
            n -= len(chunk)
        return bytes(out)

    def readinto(self, b):
        data = self.read(len(b))
        b[: len(data)] = data
        return len(data)


def safe_target(root, name):
    """Reject absolute paths, drive letters and '..' traversal; returns the resolved destination path."""
    if not name or name.startswith(("/", "\\")) or ":" in name:
        raise ValueError(f"unsafe path in archive: {name}")
    root_real = os.path.realpath(root)
    dest = os.path.realpath(os.path.join(root, name))
    if os.path.commonpath([dest, root_real]) != root_real:
        raise ValueError(f"path traversal blocked: {name}")
    return dest


def crc_of(path):
    crc = 0
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            crc = zlib.crc32(chunk, crc)
    return crc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=os.path.join(desktop_dir(), "CIVITRACE_Road_Damage_Dataset"))
    ap.add_argument("--limit", type=int, default=0, help="extract only N train images (+annotations) and N test images")
    a = ap.parse_args()
    raw = os.path.join(a.dest, "raw")
    meta = os.path.join(a.dest, "metadata")
    os.makedirs(raw, exist_ok=True); os.makedirs(meta, exist_ok=True)
    print(f"OS: {sys.platform}  Destination: {a.dest}")
    free = shutil.disk_usage(a.dest).free
    print(f"Free space: {free / 1e9:.1f} GB")
    if free < 3e9:
        sys.exit("Not enough free disk space (need ~3 GB headroom).")

    art, f = figshare_file()
    print(f"Source: {art['title']}  DOI {art['doi']}  licence {art['license']['name']}")
    zip_path = os.path.join(raw, "RDD2022_India.zip")

    def resolve():  # follow the Figshare redirect to a fresh signed storage URL
        with urllib.request.urlopen(urllib.request.Request(f["download_url"], headers={"Range": "bytes=0-0", "User-Agent": UA}), timeout=60) as r:
            return r.url
    remote = HttpRangeFile(resolve, f["size"])
    outer = zipfile.ZipFile(io.BufferedReader(remote, buffer_size=1 << 20))
    info = outer.getinfo(INNER)
    print(f"Remote member {INNER}: {info.file_size:,} bytes, CRC-32 {info.CRC:08x}")

    status = "downloaded"
    if os.path.exists(zip_path) and os.path.getsize(zip_path) == info.file_size and crc_of(zip_path) == info.CRC:
        status = "already present (size and CRC-32 verified, not re-downloaded)"
        print(status)
    else:
        remote.block = 16 * 1024 * 1024
        t0, done, crc = time.time(), 0, 0
        tmp = zip_path + ".part"
        with outer.open(info) as src, open(tmp, "wb") as out:  # zipfile also checks CRC-32 at EOF
            while True:
                chunk = src.read(1 << 22)
                if not chunk:
                    break
                crc = zlib.crc32(chunk, crc); out.write(chunk); done += len(chunk)
                el = max(time.time() - t0, 0.1)
                print(f"\r  {done / 1e6:7.1f} / {info.file_size / 1e6:.1f} MB  {100 * done / info.file_size:5.1f}%  {done / 1e6 / el:5.1f} MB/s", end="", flush=True)
        print()
        if done != info.file_size or crc != info.CRC:
            os.remove(tmp)
            sys.exit(f"Integrity check failed (size {done} vs {info.file_size}, crc {crc:08x} vs {info.CRC:08x})")
        os.replace(tmp, zip_path)
        print("Size and CRC-32 verified.")

    inner = zipfile.ZipFile(zip_path)
    bad = inner.testzip()
    if bad:
        sys.exit(f"Corrupt member in India.zip: {bad}")
    members = [m for m in inner.infolist() if not m.is_dir()]
    if a.limit:
        tr = [m for m in members if "/train/images/" in m.filename][: a.limit]
        te = [m for m in members if "/test/images/" in m.filename][: a.limit]
        keep = {os.path.splitext(os.path.basename(m.filename))[0] for m in tr}
        members = tr + te + [m for m in members if "/annotations/" in m.filename and os.path.splitext(os.path.basename(m.filename))[0] in keep]
    extracted, skipped = 0, 0
    for m in members:
        dest = safe_target(os.path.join(raw, "extracted"), m.filename)
        if os.path.exists(dest) and os.path.getsize(dest) == m.file_size:
            skipped += 1
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with inner.open(m) as src, open(dest, "wb") as out:
            shutil.copyfileobj(src, out)
        extracted += 1
    print(f"Extracted {extracted} files ({skipped} already present) to {os.path.join(raw, 'extracted')}")

    record = {
        "dataset": "RDD2022 - India subset",
        "source": {"repository": "https://github.com/sekilab/RoadDamageDetector", "figshare_doi": art["doi"], "outer_archive": ARCHIVE_NAME,
                   "outer_archive_md5": f.get("computed_md5"), "member": INNER, "member_size": info.file_size, "member_crc32": f"{info.CRC:08x}",
                   "method": "HTTP range requests on the official Figshare archive; only RDD2022/India.zip downloaded",
                   "official_s3_link_status": "README link https://bigdatacup.s3.ap-northeast-1.amazonaws.com/.../RDD2022_India.zip returned HTTP 403 when checked"},
        "licence": {"readme_statement": "Images: Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)", "figshare_record": art["license"]["name"],
                    "attribution_required": True,
                    "redistribution": "Not redistributed by CIVITRACE; kept outside the git repository. Follow CC BY-SA 4.0 if you share it."},
        "citation": "Arya, D., Maeda, H., Ghosh, S. K., Toshniwal, D., Sekimoto, Y. (2024). RDD2022: A multi-national image dataset for automatic road damage detection. Geoscience Data Journal, 11(4), 846-862.",
        "download_status": status, "integrity": "outer member size + CRC-32 verified; inner ZIP testzip() passed",
        "extracted_files": len(members), "subset_limit": a.limit or None,
        "recorded_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    with open(os.path.join(meta, "download_record.json"), "w", encoding="utf-8") as fh:
        json.dump(record, fh, indent=2)
    print(f"Record written: {os.path.join(meta, 'download_record.json')}")


if __name__ == "__main__":
    main()
