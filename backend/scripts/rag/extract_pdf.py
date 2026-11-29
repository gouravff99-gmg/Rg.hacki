"""Extract text per page from a PDF for the road-sector knowledge base, with OCR for scanned pages.

Usage: python -I extract_pdf.py <file.pdf>
Prints one JSON object: {"page_count", "title", "ocr": {...}, "pages": [{"page", "text", "method", "chars", "error"?}]}
  method: "text" (embedded text layer) | "ocr" | "none" (no usable text; see "error")

OCR (only for pages without a usable text layer, or whose text is legacy-font Kannada mojibake):
  - Renderer: PyMuPDF if installed (renders any page); otherwise the page's largest embedded image via pypdf + Pillow
    (typical for scanned pages).
  - Engine: Tesseract. TESSERACT_CMD (default: on PATH, then C:/Program Files/Tesseract-OCR/tesseract.exe),
    TESSDATA_DIR (optional), OCR_LANGS (default eng+kan+hin, limited to the installed language models).
  - Output with mean word confidence below OCR_MIN_CONF (default 55) is rejected and reported, never indexed as junk.
Page numbers are the PDF's physical page index (1-based).
"""
import io, json, os, re, shutil, subprocess, sys, tempfile

from pypdf import PdfReader

MIN_CHARS = 40


def clean(t: str) -> str:
    t = t.replace("\u00ad", "").replace("\x00", "")
    t = re.sub(r"(\w)-\n(\w)", r"\1\2", t)          # re-join hyphenated line breaks
    t = re.sub(r"[ \t\u00a0]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def garbled(line: str) -> bool:
    # Legacy (Nudi/Baraha) Kannada fonts extract as Latin-1 mojibake.
    return len(line) > 8 and len(re.findall(r"[\u00c0-\u00ff\u00a7\u00a5\u00b8\u00ba\u00aa\u00ae\u00b4\u00b0]", line)) / len(line) > 0.25


def usable(text: str) -> str:
    return "\n".join(l for l in text.split("\n") if not garbled(l)).strip()


def find_tesseract():
    cmd = os.environ.get("TESSERACT_CMD") or shutil.which("tesseract")
    if not cmd and os.path.exists(r"C:\Program Files\Tesseract-OCR\tesseract.exe"):
        cmd = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if not cmd:
        return None, []
    args = [cmd] + (["--tessdata-dir", os.environ["TESSDATA_DIR"]] if os.environ.get("TESSDATA_DIR") else [])
    try:
        out = subprocess.run(args + ["--list-langs"], capture_output=True, text=True, timeout=30).stdout
    except Exception:
        return None, []
    langs = [l.strip() for l in out.splitlines()[1:] if l.strip() and l.strip() != "osd"]
    return args, langs


def renderer():
    try:
        import fitz  # PyMuPDF
        return "pymupdf", fitz
    except ImportError:
        try:
            import PIL  # noqa: F401  (pypdf needs Pillow to decode embedded images)
            return "embedded-image", None
        except ImportError:
            return None, None


def page_image(kind, fitz_mod, path, reader, index):
    """PNG bytes for page `index`, or None."""
    if kind == "pymupdf":
        doc = fitz_mod.open(path)
        try:
            return doc[index].get_pixmap(dpi=300).tobytes("png")
        finally:
            doc.close()
    images = list(reader.pages[index].images)
    if not images:
        return None
    img = max(images, key=lambda im: im.image.size[0] * im.image.size[1]).image
    buf = io.BytesIO()
    img.convert("L").save(buf, format="PNG")
    return buf.getvalue()


def ocr(args, langs, png):
    """(text, mean_confidence) from Tesseract's TSV output."""
    with tempfile.TemporaryDirectory() as d:
        f = os.path.join(d, "page.png")
        open(f, "wb").write(png)
        r = subprocess.run(args + [f, "stdout", "-l", "+".join(langs), "--psm", "3", "tsv"], capture_output=True, text=True, encoding="utf-8", timeout=180)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or "tesseract failed").strip().splitlines()[-1][:200])
    words, confs, line_key, lines = [], [], None, []
    for row in r.stdout.splitlines()[1:]:
        c = row.split("\t")
        if len(c) < 12 or not c[11].strip():
            continue
        try:
            conf = float(c[10])
        except ValueError:
            continue
        if conf < 0:
            continue
        key = (c[2], c[3], c[4])  # block, paragraph, line
        if key != line_key:
            lines.append([]); line_key = key
        lines[-1].append(c[11]); confs.append(conf)
    text = "\n".join(" ".join(l) for l in lines)
    return clean(text), (sum(confs) / len(confs) if confs else 0.0)


def main(path: str) -> None:
    reader = PdfReader(path)
    min_conf = float(os.environ.get("OCR_MIN_CONF", "55"))
    args, installed = find_tesseract()
    wanted = os.environ.get("OCR_LANGS", "eng+kan+hin").split("+")
    langs = [l for l in wanted if l in installed]
    kind, fitz_mod = renderer()
    ocr_info = {"engine": "tesseract" if args else None, "languages": langs, "missing_languages": [l for l in wanted if l not in installed],
                "renderer": kind, "available": bool(args and langs and kind)}
    pages = []
    for i, p in enumerate(reader.pages):
        try:
            text = clean(p.extract_text() or "")
        except Exception as e:  # one bad page must not lose the whole document
            text, err = "", str(e)[:200]
        if len(usable(text)) >= MIN_CHARS:
            pages.append({"page": i + 1, "text": text, "method": "text", "chars": len(text)})
            continue
        entry = {"page": i + 1, "text": text, "method": "none", "chars": len(text)}
        if not ocr_info["available"]:
            entry["error"] = "No usable text layer; OCR unavailable (" + ("Tesseract not found" if not args else "no OCR language model" if not langs else "no page renderer") + ")"
        else:
            try:
                png = page_image(kind, fitz_mod, path, reader, i)
                if png is None:
                    entry["error"] = "No usable text layer and no embedded image to OCR (install PyMuPDF to render vector pages)"
                else:
                    otext, conf = ocr(args, langs, png)
                    entry["ocr_confidence"] = round(conf, 1)
                    if len(otext) >= MIN_CHARS and conf >= min_conf:
                        entry.update(text=otext, method="ocr", chars=len(otext))
                    else:
                        entry["error"] = f"OCR output rejected (mean confidence {conf:.0f} < {min_conf:.0f} or too little text)" + \
                            (f"; language models missing: {'+'.join(ocr_info['missing_languages'])}" if ocr_info["missing_languages"] else "")
            except Exception as e:
                entry["error"] = f"OCR failed: {str(e)[:200]}"
        pages.append(entry)
    meta = reader.metadata or {}
    out = {"page_count": len(pages), "title": (meta.get("/Title") or None), "ocr": ocr_info, "pages": pages}
    sys.stdout.reconfigure(encoding="utf-8")
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: extract_pdf.py <file.pdf>")
    main(sys.argv[1])
