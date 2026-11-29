"""Extract text per page from a PDF for the road-sector knowledge base.

Usage: python -I extract_pdf.py <file.pdf>
Prints one JSON object to stdout: {"pages": [{"page": 1, "text": "..."}], "title": ..., "page_count": N}
Page numbers are the PDF's physical page index (1-based), which is what a viewer jumps to.
Pages with no extractable text are reported with empty text (scanned images; OCR is not installed).
"""
import json
import re
import sys

from pypdf import PdfReader


def clean(t: str) -> str:
    t = t.replace("­", "").replace("\x00", "")
    t = re.sub(r"(\w)-\n(\w)", r"\1\2", t)          # re-join hyphenated line breaks
    t = re.sub(r"[ \t ]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def main(path: str) -> None:
    reader = PdfReader(path)
    pages = []
    for i, p in enumerate(reader.pages):
        try:
            text = clean(p.extract_text() or "")
        except Exception as e:  # one bad page must not lose the whole document
            text = ""
            print(f"page {i + 1}: {e}", file=sys.stderr)
        pages.append({"page": i + 1, "text": text})
    meta = reader.metadata or {}
    out = {"page_count": len(pages), "title": (meta.get("/Title") or None), "pages": pages}
    sys.stdout.reconfigure(encoding="utf-8")
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: extract_pdf.py <file.pdf>")
    main(sys.argv[1])
