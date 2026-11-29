"""
Optimise the prepared CIVITRACE road-damage dataset folder (run after prepare_dataset.py). Safe to re-run.

1. Verifies every extracted file against the CRC-32 values in the original ZIP, then deletes the redundant ZIP
   (~527 MB). Its size/CRC stay in metadata/download_record.json; download_rdd2022_india.py can fetch it again.
2. optimized/thumbnails/  480 px JPEG thumbnails of every annotated example (fast reference display in the app).
3. optimized/crops/<category>/  the annotated damage regions (bounding boxes, 12% padding), 320 px max.
4. optimized/fewshot/  a few clear, single-category crops per class used as labelled examples for Gemini Vision.
5. processed/<category>/ sample copies replaced by thumbnails; the FTS5 index gets a thumbnail column and is compacted.
6. README.md describing the folder. Originals in raw/extracted/ are never modified.
Requires Pillow.  Usage: python optimize_dataset.py [--dest DIR] [--keep-zip]
"""
import argparse, json, os, shutil, sqlite3, zipfile, zlib
from PIL import Image, ImageOps
from download_rdd2022_india import desktop_dir

FEWSHOT_CLASSES = ["pothole", "alligator_crack", "longitudinal_crack", "transverse_crack"]


def crc_of(path):
    crc = 0
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            crc = zlib.crc32(chunk, crc)
    return crc


def save_jpeg(img, path, max_side, quality):
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((max_side, max_side), Image.LANCZOS)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, "JPEG", quality=quality, optimize=True, progressive=True)


def folder_size(p):
    return sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(p) for f in fs)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=os.path.join(desktop_dir(), "CIVITRACE_Road_Damage_Dataset"))
    ap.add_argument("--keep-zip", action="store_true")
    a = ap.parse_args()
    D = a.dest
    before = folder_size(D)
    meta = json.load(open(os.path.join(D, "metadata", "image_metadata.json"), encoding="utf-8"))
    rec_path = os.path.join(D, "metadata", "download_record.json")
    rec = json.load(open(rec_path, encoding="utf-8"))

    # 1. verify extraction against the ZIP, then drop the ZIP
    zip_path = os.path.join(D, "raw", "RDD2022_India.zip")
    if os.path.exists(zip_path):
        z = zipfile.ZipFile(zip_path)
        bad = []
        for m in z.infolist():
            if m.is_dir():
                continue
            f = os.path.join(D, "raw", "extracted", *m.filename.split("/"))
            if not os.path.exists(f) or os.path.getsize(f) != m.file_size or crc_of(f) != m.CRC:
                bad.append(m.filename)
        z.close()
        print(f"Verified extracted files against the ZIP: {len(bad)} mismatches")
        if bad:
            raise SystemExit(f"Extraction does not match the ZIP (e.g. {bad[:3]}); keeping the ZIP. Re-run the downloader.")
        if not a.keep_zip:
            os.remove(zip_path)
            rec["zip_removed_after_verification"] = True
            rec["zip_note"] = "Removed to save space after every extracted file matched its CRC-32. Re-download with download_rdd2022_india.py."
            json.dump(rec, open(rec_path, "w", encoding="utf-8"), indent=2)
            print("Removed redundant ZIP (527 MB)")

    # 2 + 3. thumbnails and bounding-box crops
    opt = os.path.join(D, "optimized")
    crops_by_cat = {c: [] for c in FEWSHOT_CLASSES}
    thumbs = 0
    for r in meta:
        if r["annotation_status"] != "available" or not r["bounding_boxes"]:
            continue
        src = os.path.join(D, r["image_path"])
        thumb_rel = f"optimized/thumbnails/{r['image_id']}.jpg"
        with Image.open(src) as im:
            if not os.path.exists(os.path.join(D, thumb_rel)):
                save_jpeg(im.copy(), os.path.join(D, thumb_rel), 480, 80)
            thumbs += 1
            W, H = im.size
            cats_in_image = {b["category"] for b in r["bounding_boxes"]}
            for i, b in enumerate(r["bounding_boxes"]):
                if b["category"] not in crops_by_cat or not b["bbox_xyxy"]:
                    continue
                x1, y1, x2, y2 = b["bbox_xyxy"]
                bw, bh = x2 - x1, y2 - y1
                if bw < 24 or bh < 24:
                    continue
                px, py = int(bw * 0.12), int(bh * 0.12)
                box = (max(0, x1 - px), max(0, y1 - py), min(W, x2 + px), min(H, y2 + py))
                rel = f"optimized/crops/{b['category']}/{r['image_id']}_{i}.jpg"
                if not os.path.exists(os.path.join(D, rel)):
                    save_jpeg(im.crop(box), os.path.join(D, rel), 320, 82)
                crops_by_cat[b["category"]].append({"path": rel, "image_id": r["image_id"], "area": bw * bh, "pure": len(cats_in_image) == 1, "bbox": b["bbox_xyxy"]})
        r["thumbnail"] = thumb_rel
    print(f"Thumbnails: {thumbs}; crops: " + ", ".join(f"{k} {len(v)}" for k, v in crops_by_cat.items()))

    # 4. few-shot set: largest single-category crops (clear examples), 2 per class
    fs_dir = os.path.join(opt, "fewshot")
    os.makedirs(fs_dir, exist_ok=True)
    fewshot = []
    for c in FEWSHOT_CLASSES:
        cand = sorted([x for x in crops_by_cat[c] if x["pure"]] or crops_by_cat[c], key=lambda x: -x["area"])
        seen = set()
        for x in cand:
            if x["image_id"] in seen:
                continue
            seen.add(x["image_id"])
            dst = f"optimized/fewshot/{c}_{len([f for f in fewshot if f['category'] == c]) + 1}.jpg"
            shutil.copy2(os.path.join(D, x["path"]), os.path.join(D, dst))
            fewshot.append({"category": c, "path": dst, "source_image_id": x["image_id"], "bbox_xyxy": x["bbox"], "label_source": "RDD2022 annotation"})
            if len([f for f in fewshot if f["category"] == c]) == 2:
                break
    json.dump(fewshot, open(os.path.join(fs_dir, "fewshot.json"), "w", encoding="utf-8"), indent=2)
    json.dump({c: [x["path"] for x in v] for c, v in crops_by_cat.items()}, open(os.path.join(opt, "crops_index.json"), "w", encoding="utf-8"))
    print(f"Few-shot examples: {len(fewshot)}")

    # 5. processed/<category>: thumbnails instead of full-size copies
    for c in os.listdir(os.path.join(D, "processed")):
        folder = os.path.join(D, "processed", c)
        for f in os.listdir(folder):
            if f.lower().endswith(".jpg"):
                p = os.path.join(folder, f)
                with Image.open(p) as im:
                    if max(im.size) > 480:
                        im.load()
                        save_jpeg(im.copy(), p, 480, 80)
    json.dump(meta, open(os.path.join(D, "metadata", "image_metadata.json"), "w", encoding="utf-8"))

    idx = os.path.join(D, "rag", "road_damage_index", "index.sqlite")
    con = sqlite3.connect(idx)
    cols = [r[1] for r in con.execute("PRAGMA table_info(docs)")]
    if "thumbnail" not in cols:
        con.execute("ALTER TABLE docs ADD COLUMN thumbnail TEXT")
    con.executemany("UPDATE docs SET thumbnail = ? WHERE id = ?", [(r["thumbnail"], r["image_id"]) for r in meta if r.get("thumbnail")])
    con.execute("INSERT INTO docs_fts(docs_fts) VALUES('optimize')")
    con.commit()
    con.execute("VACUUM")
    con.close()

    after = folder_size(D)
    readme = f"""# CIVITRACE Road Damage Dataset

DEMO / reference data for CIVITRACE. Not citizen complaints. Source: RDD2022 India subset (Figshare DOI {rec['source'].get('figshare_doi')}),
licence CC BY-SA 4.0 (README) / CC BY 4.0 (Figshare record). Cite: {rec.get('citation')}

| Folder | Contents |
|---|---|
| raw/extracted/India/ | Original images and PASCAL VOC annotations, unmodified (train: images + xmls, test: images only) |
| metadata/ | dataset_manifest.json, image_metadata.json (one record per image), damage_categories.json, download_record.json |
| processed/<category>/ | index.json of images per damage category + a few 480 px sample images |
| optimized/thumbnails/ | 480 px JPEG thumbnail per annotated image (served by the app as reference examples) |
| optimized/crops/<category>/ | Annotated damage regions cropped from the originals (320 px) |
| optimized/fewshot/ | Clear labelled crops per class, sent to Gemini Vision as examples (fewshot.json lists their source boxes) |
| rag/ | road_damage_knowledge.json, road_damage_chunks.json, road_damage_index/index.sqlite (SQLite FTS5 / BM25) |
| reports/dataset_summary.md | Counts per category, split, licence |

Size: {before / 1e6:.0f} MB before optimisation, {after / 1e6:.0f} MB after.
Regenerate: backend/scripts/dataset/download_rdd2022_india.py -> prepare_dataset.py -> optimize_dataset.py
"""
    open(os.path.join(D, "README.md"), "w", encoding="utf-8").write(readme)
    print(f"Folder size: {before / 1e6:.0f} MB -> {after / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
