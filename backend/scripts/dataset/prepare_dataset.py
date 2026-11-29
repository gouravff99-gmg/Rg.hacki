"""
Organise the extracted RDD2022 India subset for CIVITRACE: metadata, category folders, RAG chunks and an FTS5 index.

Reads  <dataset>/raw/extracted/India/{train,test}/...  (left untouched)
Writes <dataset>/processed/<category>/index.json (+ a few sample images per category)
       <dataset>/metadata/{dataset_manifest,image_metadata,damage_categories}.json
       <dataset>/rag/{road_damage_knowledge,road_damage_chunks}.json and rag/road_damage_index/index.sqlite (FTS5)
       <dataset>/reports/dataset_summary.md
No annotation is invented: test images (no labels in RDD2022) are marked "unavailable".
Usage: python prepare_dataset.py [--dest DIR] [--samples N]
"""
import argparse, collections, datetime, json, os, shutil, sqlite3, struct, sys
import xml.etree.ElementTree as ET  # trusted official source; files are small PASCAL VOC XML
from download_rdd2022_india import desktop_dir

LABELS = {  # RDD2022 README: {D00: Longitudinal Crack, D10: Transverse Crack, D20: Aligator Crack, D40: Pothole}
    "D00": "longitudinal_crack", "D10": "transverse_crack", "D20": "alligator_crack", "D40": "pothole",
}
CATEGORIES = {
    "pothole": {"name": "Pothole", "rdd_labels": ["D40"], "definition": "A bowl-shaped hole in the road surface where pavement material is missing, exposing the base.", "complaint_category": "Roads and potholes"},
    "longitudinal_crack": {"name": "Longitudinal crack", "rdd_labels": ["D00"], "definition": "A crack running parallel to the direction of traffic / road centre line.", "complaint_category": "Roads and potholes"},
    "transverse_crack": {"name": "Transverse crack", "rdd_labels": ["D10"], "definition": "A crack running across the road, roughly perpendicular to the direction of traffic.", "complaint_category": "Roads and potholes"},
    "alligator_crack": {"name": "Alligator crack", "rdd_labels": ["D20"], "definition": "Interconnected cracks forming a pattern like alligator skin, usually indicating structural fatigue of the pavement.", "complaint_category": "Roads and potholes"},
    "broken_road": {"name": "Broken road", "rdd_labels": [], "definition": "Large sections of collapsed or missing pavement. RDD2022 has no label for this; folder kept for CIVITRACE classifications.", "complaint_category": "Roads and potholes"},
    "unknown": {"name": "Unknown / unlabelled", "rdd_labels": [], "definition": "Images without annotations (RDD2022 test split) or with labels outside D00/D10/D20/D40.", "complaint_category": None},
}
SEVERITY_ORDER = ["pothole", "alligator_crack", "transverse_crack", "longitudinal_crack"]


def jpeg_size(path):
    with open(path, "rb") as f:
        if f.read(2) != b"\xff\xd8":
            return None, None
        while True:
            m = f.read(2)
            if len(m) < 2 or m[0] != 0xFF:
                return None, None
            if m[1] in (0xC0, 0xC1, 0xC2):
                f.read(3)
                h, w = struct.unpack(">HH", f.read(4))
                return w, h
            seg = struct.unpack(">H", f.read(2))[0]
            f.seek(seg - 2, 1)


def parse_voc(path):
    root = ET.parse(path).getroot()
    size = root.find("size")
    w = int(size.findtext("width") or 0) if size is not None else 0
    h = int(size.findtext("height") or 0) if size is not None else 0
    objs = []
    for o in root.findall("object"):
        label = (o.findtext("name") or "").strip()
        bb = o.find("bndbox")
        box = None
        if bb is not None:
            try:
                box = [int(float(bb.findtext(k))) for k in ("xmin", "ymin", "xmax", "ymax")]
            except (TypeError, ValueError):
                box = None
        objs.append({"rdd_label": label, "category": LABELS.get(label, "unknown"), "bbox_xyxy": box})
    return w, h, objs


def describe(objs):
    if not objs:
        return "Annotation file present but contains no damage objects (no labelled damage)."
    c = collections.Counter(o["category"] for o in objs)
    parts = [f"{n} {CATEGORIES[k]['name'].lower()}{'s' if n > 1 else ''}" for k, n in c.most_common()]
    labels = sorted({o["rdd_label"] for o in objs})
    return f"Annotated road damage: {', '.join(parts)} (RDD2022 labels {', '.join(labels)})."


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=os.path.join(desktop_dir(), "CIVITRACE_Road_Damage_Dataset"))
    ap.add_argument("--samples", type=int, default=24, help="sample images copied per category folder")
    a = ap.parse_args()
    src = os.path.join(a.dest, "raw", "extracted", "India")
    if not os.path.isdir(src):
        sys.exit(f"Extracted dataset not found at {src}. Run download_rdd2022_india.py first.")
    for d in ["processed", "metadata", "rag/road_damage_index", "reports"] + [f"processed/{k}" for k in CATEGORIES]:
        os.makedirs(os.path.join(a.dest, d), exist_ok=True)

    records, missing = [], 0
    for split in ("train", "test"):
        img_dir = os.path.join(src, split, "images")
        ann_dir = os.path.join(src, split, "annotations", "xmls")
        if not os.path.isdir(img_dir):
            continue
        for fn in sorted(os.listdir(img_dir)):
            if not fn.lower().endswith((".jpg", ".jpeg", ".png")):
                continue
            stem = os.path.splitext(fn)[0]
            xml = os.path.join(ann_dir, stem + ".xml")
            rel = os.path.relpath(os.path.join(img_dir, fn), a.dest).replace("\\", "/")
            if os.path.exists(xml):
                w, h, objs = parse_voc(xml)
                if not w:
                    w, h = jpeg_size(os.path.join(img_dir, fn))
                cats = sorted({o["category"] for o in objs}, key=lambda k: SEVERITY_ORDER.index(k) if k in SEVERITY_ORDER else 99)
                primary = cats[0] if cats else "unknown"
                rec = {"image_id": f"rdd_in_{split}_{stem}", "image_path": rel, "split": split, "width": w, "height": h,
                       "annotation_status": "available", "annotation_path": os.path.relpath(xml, a.dest).replace("\\", "/"),
                       "damage_category": primary, "damage_categories": cats, "bounding_boxes": objs, "description": describe(objs)}
            else:
                missing += 1
                w, h = jpeg_size(os.path.join(img_dir, fn))
                rec = {"image_id": f"rdd_in_{split}_{stem}", "image_path": rel, "split": split, "width": w, "height": h,
                       "annotation_status": "unavailable", "annotation_path": None, "damage_category": "unknown", "damage_categories": [],
                       "bounding_boxes": [], "description": "No annotation available for this image (RDD2022 provides labels for the train split only)."}
            rec.update({"dataset_source": "RDD2022 India", "country": "India", "is_demo": True})
            records.append(rec)

    by_cat = collections.defaultdict(list)
    for r in records:
        by_cat[r["damage_category"]].append(r)
        for extra in r["damage_categories"][1:]:
            by_cat[extra].append(r)
    for k in CATEGORIES:
        folder = os.path.join(a.dest, "processed", k)
        items = by_cat.get(k, [])
        samples = []
        for r in [x for x in items if x["damage_category"] == k][: a.samples]:
            dst = os.path.join(folder, os.path.basename(r["image_path"]))
            if not os.path.exists(dst):
                shutil.copy2(os.path.join(a.dest, r["image_path"]), dst)
            samples.append(os.path.relpath(dst, a.dest).replace("\\", "/"))
        with open(os.path.join(folder, "index.json"), "w", encoding="utf-8") as fh:
            json.dump({"category": k, "images_containing_category": len(items), "primary_category_images": sum(1 for x in items if x["damage_category"] == k),
                       "image_ids": [x["image_id"] for x in items], "sample_copies": samples,
                       "note": "Originals stay in raw/; this folder holds an index and a few sample copies."}, fh, indent=1)
        for r in records:
            if r["image_path"].endswith(tuple(os.path.basename(s) for s in samples)) and r["damage_category"] == k:
                r["sample_copy"] = next(s for s in samples if s.endswith(os.path.basename(r["image_path"])))

    label_counts = collections.Counter(o["rdd_label"] for r in records for o in r["bounding_boxes"])
    object_counts = collections.Counter(o["category"] for r in records for o in r["bounding_boxes"])
    primary_counts = collections.Counter(r["damage_category"] for r in records)
    split_counts = collections.Counter(r["split"] for r in records)
    annotated = sum(1 for r in records if r["annotation_status"] == "available")
    dl = {}
    try:
        dl = json.load(open(os.path.join(a.dest, "metadata", "download_record.json"), encoding="utf-8"))
    except FileNotFoundError:
        pass
    manifest = {
        "name": "CIVITRACE Road Damage Dataset (RDD2022 India subset)", "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "is_demo": True, "purpose": "Reference examples for road-damage classification and RAG retrieval. Not citizen complaints.",
        "source": dl.get("source"), "licence": dl.get("licence"), "citation": dl.get("citation"),
        "download_status": dl.get("download_status"), "integrity": dl.get("integrity"),
        "totals": {"images": len(records), "annotated_images": annotated, "images_without_annotations": missing,
                   "annotated_objects": sum(object_counts.values()), "splits": dict(split_counts)},
        "rdd_label_counts": dict(label_counts), "object_counts_by_category": dict(object_counts),
        "images_by_primary_category": dict(primary_counts),
        "unmapped_labels": sorted(l for l in label_counts if l not in LABELS),
    }
    json.dump(manifest, open(os.path.join(a.dest, "metadata", "dataset_manifest.json"), "w", encoding="utf-8"), indent=2)
    json.dump(records, open(os.path.join(a.dest, "metadata", "image_metadata.json"), "w", encoding="utf-8"))
    json.dump({"label_map": LABELS, "categories": CATEGORIES}, open(os.path.join(a.dest, "metadata", "damage_categories.json"), "w", encoding="utf-8"), indent=2)

    # RAG: textual knowledge + one chunk per annotated image (images themselves are not embedded).
    knowledge = [{"id": f"damage_{k}", "kind": "damage_category", "title": v["name"], "category": k,
                  "text": f"{v['name']}: {v['definition']} RDD2022 labels: {', '.join(v['rdd_labels']) or 'none'}. CIVITRACE complaint category: {v['complaint_category'] or 'decided by an administrator'}."}
                 for k, v in CATEGORIES.items()]
    chunks = [{"id": r["image_id"], "kind": "dataset_example", "category": r["damage_category"], "title": f"RDD2022 India {r['split']} image {os.path.basename(r['image_path'])}",
               "text": f"{r['description']} Similar labels: {', '.join(CATEGORIES[c]['name'] for c in r['damage_categories']) or 'none'}. Associated complaint category: Roads and potholes. Source: RDD2022 India ({r['split']} split).",
               "image_path": r["image_path"], "sample_copy": r.get("sample_copy"), "bbox_count": len(r["bounding_boxes"])}
              for r in records if r["annotation_status"] == "available" and r["bounding_boxes"]]
    json.dump(knowledge, open(os.path.join(a.dest, "rag", "road_damage_knowledge.json"), "w", encoding="utf-8"), indent=2)
    json.dump(chunks, open(os.path.join(a.dest, "rag", "road_damage_chunks.json"), "w", encoding="utf-8"))
    idx = os.path.join(a.dest, "rag", "road_damage_index", "index.sqlite")
    if os.path.exists(idx):
        os.remove(idx)
    con = sqlite3.connect(idx)
    con.executescript("""
      CREATE TABLE docs (id TEXT PRIMARY KEY, kind TEXT, category TEXT, title TEXT, text TEXT, image_path TEXT, sample_copy TEXT, bbox_count INTEGER);
      CREATE VIRTUAL TABLE docs_fts USING fts5(title, text, category, content='docs', content_rowid='rowid');
    """)
    for d in knowledge + chunks:
        con.execute("INSERT INTO docs VALUES (?,?,?,?,?,?,?,?)", (d["id"], d["kind"], d["category"], d["title"], d["text"], d.get("image_path"), d.get("sample_copy"), d.get("bbox_count", 0)))
    con.execute("INSERT INTO docs_fts (rowid, title, text, category) SELECT rowid, title, text, category FROM docs")
    con.commit(); con.close()

    lines = ["# CIVITRACE Road Damage Dataset — summary", "", "**DEMO / reference data — not citizen complaints.**", "",
             f"- Source: RDD2022 India subset, {(dl.get('source') or {}).get('figshare_doi', 'Figshare')} ({(dl.get('licence') or {}).get('readme_statement', 'CC BY-SA 4.0')}; Figshare: {(dl.get('licence') or {}).get('figshare_record', 'CC BY 4.0')})",
             f"- Download: {dl.get('download_status', 'unknown')} — {dl.get('integrity', '')}",
             f"- Total images: **{len(records)}** (train {split_counts.get('train', 0)}, test {split_counts.get('test', 0)})",
             f"- Images with annotations: **{annotated}**; without annotations: **{missing}** (RDD2022 test split has no labels)",
             f"- Annotated damage objects: **{sum(object_counts.values())}**", "", "## Objects per category", "", "| Category | RDD label | Objects | Images (primary) |", "|---|---|---|---|"]
    for k, v in CATEGORIES.items():
        lines.append(f"| {v['name']} | {', '.join(v['rdd_labels']) or '—'} | {object_counts.get(k, 0)} | {primary_counts.get(k, 0)} |")
    if manifest["unmapped_labels"]:
        lines += ["", f"Labels outside D00/D10/D20/D40 found and mapped to *unknown*: {', '.join(manifest['unmapped_labels'])}"]
    lines += ["", "## RAG", "", f"- {len(knowledge)} category definitions + {len(chunks)} annotated-image chunks indexed with SQLite FTS5 (BM25) at `rag/road_damage_index/index.sqlite`.",
              "- Images are not embedded; visual understanding is done by Gemini Vision, and these labelled examples are retrieved by metadata/keywords.",
              "", "## Citation", "", dl.get("citation", "")]
    open(os.path.join(a.dest, "reports", "dataset_summary.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(json.dumps(manifest["totals"], indent=1))
    print("objects:", dict(object_counts), "unmapped:", manifest["unmapped_labels"])
    print(f"Wrote metadata, processed/, rag/ and reports/ under {a.dest}")


if __name__ == "__main__":
    main()
