"""Process official Karnataka boundary data into web-ready files (standard library only).

Inputs (originals, never modified), in data/geo/raw/:
  ksrsac_District_KML.zip, ksrsac_Taluk_KML.zip  - KSRSAC / KGIS (Karnataka State Remote Sensing Applications Centre)
  soi_KARNATAKA.zip                               - Survey of India village boundary database (shapefile, LCC projection)
Outputs in data/geo/processed/:
  karnataka_districts.geojson, karnataka_taluks.geojson  - simplified polygons for the web map
  karnataka_localities.json                             - every SoI village/town with a representative centroid
  manifest.json                                         - sources, counts, validation results
Usage: python -I process_karnataka.py <raw_dir> <processed_dir>
"""
import io, json, math, re, struct, sys, zipfile
from collections import Counter

RAW, OUT = sys.argv[1], sys.argv[2]

# KSRSAC district names -> names used by the application's districts table (official spellings kept in properties).
APP_NAME = {'Kalaburgi': 'Kalaburagi', 'Kolara': 'Kolar', 'Bengaluru (Urban)': 'Bengaluru Urban', 'Bengaluru (Rural)': 'Bengaluru Rural',
            'Chamarajanagara': 'Chamarajanagar'}
# KGIS district code 29 has taluks in the taluk layer but no polygon in the district layer (Ramanagara, renamed Bengaluru South).
MISSING_DISTRICT = {'29': {'name': 'Bengaluru South (Ramanagara)', 'ksrsac_name': None, 'lgd_code': None}}
SOI_DISTRICT = {'Kalaburagi': 'Kalaburagi', 'Kolar': 'Kolar', 'Bengaluru Urban': 'Bengaluru Urban', 'Bengaluru Rural': 'Bengaluru Rural',
                'Chamarajanagar': 'Chamarajanagar', 'Ramanagara': 'Bengaluru South (Ramanagara)'}


def kml_of(zip_name, kmz_name):
    return zipfile.ZipFile(io.BytesIO(zipfile.ZipFile(f'{RAW}/{zip_name}').read(kmz_name))).read('doc.kml').decode('utf-8')


def placemarks(kml):
    for p in kml.split('<Placemark')[1:]:
        attrs = {k.strip(): v.strip() for k, v in re.findall(r'<td>([^<]*)</td>\s*<td>([^<]*)</td>', p)}
        polys = []
        for poly in re.findall(r'<Polygon>(.*?)</Polygon>', p, re.S):
            rings = re.findall(r'<coordinates>(.*?)</coordinates>', poly, re.S)
            polys.append([[(float(c.split(',')[0]), float(c.split(',')[1])) for c in r.split()] for r in rings])
        yield attrs, polys


def simplify(pts, tol):
    """Iterative Douglas-Peucker on a closed ring; keeps ring closed and at least 4 points."""
    if len(pts) < 5:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1
        norm = math.hypot(dx, dy) or 1e-12
        best, idx = 0.0, None
        for i in range(a + 1, b):
            x, y = pts[i]
            d = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / norm if (dx or dy) else math.hypot(x - x1, y - y1)
            if d > best:
                best, idx = d, i
        if idx is not None and best > tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    out = [p for p, k in zip(pts, keep) if k]
    return out if len(out) >= 4 else pts[:: max(1, len(pts) // 4)] + [pts[0]]


def ring_area_centroid(r):
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(r, r[1:]):
        c = x1 * y2 - x2 * y1
        a += c; cx += (x1 + x2) * c; cy += (y1 + y2) * c
    if abs(a) < 1e-15:
        xs, ys = zip(*r)
        return 0.0, (sum(xs) / len(xs), sum(ys) / len(ys))
    return a / 2, (cx / (3 * a), cy / (3 * a))


def point_in_ring(x, y, r):
    inside = False
    for (x1, y1), (x2, y2) in zip(r, r[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def in_polys(x, y, polys):
    return any(point_in_ring(x, y, p[0]) and not any(point_in_ring(x, y, h) for h in p[1:]) for p in polys)


def bbox(polys):
    xs = [x for p in polys for x, _ in p[0]]; ys = [y for p in polys for _, y in p[0]]
    return [min(xs), min(ys), max(xs), max(ys)]


def centroid(polys):
    parts = [ring_area_centroid(p[0]) for p in polys]
    tot = sum(abs(a) for a, _ in parts) or 1
    return (sum(abs(a) * c[0] for a, c in parts) / tot, sum(abs(a) * c[1] for a, c in parts) / tot)


def geom(polys, tol):
    coords = [[[[round(x, 5), round(y, 5)] for x, y in simplify(r, tol)] for r in p] for p in polys]
    return {'type': 'MultiPolygon', 'coordinates': coords}


# ---- Inverse Lambert Conformal Conic (2SP), WGS84 (Snyder, Map Projections, eqs. 15-1..15-11, 7-9) ----
A, F = 6378137.0, 1 / 298.257223563
E = math.sqrt(2 * F - F * F)
LAT0, LON0, P1, P2, FE, FN = map(math.radians, (24.0, 80.0, 12.472944, 35.172806, 0, 0))
FE, FN = 4000000.0, 4000000.0
m = lambda p: math.cos(p) / math.sqrt(1 - E * E * math.sin(p) ** 2)
t = lambda p: math.tan(math.pi / 4 - p / 2) / ((1 - E * math.sin(p)) / (1 + E * math.sin(p))) ** (E / 2)
N_ = (math.log(m(P1)) - math.log(m(P2))) / (math.log(t(P1)) - math.log(t(P2)))
F_ = m(P1) / (N_ * t(P1) ** N_)
R0 = A * F_ * t(LAT0) ** N_


def lcc_inverse(x, y):
    dx, dy = x - FE, R0 - (y - FN)
    r = math.copysign(math.hypot(dx, dy), N_)
    tt = (r / (A * F_)) ** (1 / N_)
    theta = math.atan2(dx, dy)
    lat = math.pi / 2 - 2 * math.atan(tt)
    for _ in range(8):
        lat = math.pi / 2 - 2 * math.atan(tt * ((1 - E * math.sin(lat)) / (1 + E * math.sin(lat))) ** (E / 2))
    return math.degrees(theta / N_ + LON0), math.degrees(lat)


def main():
    # ---- districts ----
    districts = {}
    for at, polys in placemarks(kml_of('ksrsac_District_KML.zip', 'District.kmz')):
        code = at['KGISDistrictCode']
        official = at['KGISDistrictName'].strip()
        districts[code] = {'code': code, 'name': APP_NAME.get(official, official), 'ksrsac_name': official, 'lgd_code': at.get('LGD_DistrictCode'),
                           'last_edited': at.get('last_edited_date'), 'polys': polys, 'derived': False}
    # ---- taluks ----
    taluks = []
    for at, polys in placemarks(kml_of('ksrsac_Taluk_KML.zip', 'Taluk.kmz')):
        taluks.append({'code': at['KGISTalukCode'], 'name': at['KGISTalukName'].strip(), 'lgd_code': at.get('LGD_TalukCode'), 'district_code': at['KGISDistrictCode'],
                       'polys': polys, 'bbox': bbox(polys)})
    for code, meta in MISSING_DISTRICT.items():
        parts = [p for tk in taluks if tk['district_code'] == code for p in tk['polys']]
        if parts and code not in districts:
            districts[code] = {'code': code, **meta, 'last_edited': None, 'polys': parts, 'derived': True}
    for d in districts.values():
        d['bbox'] = bbox(d['polys']); d['centroid'] = centroid(d['polys'])
    taluk_issues = [tk['name'] for tk in taluks if not in_polys(*centroid(tk['polys']), districts[tk['district_code']]['polys'])]

    # ---- Survey of India villages: attributes (DBF) + polygon centroids (SHP, projected) ----
    z = zipfile.ZipFile(f'{RAW}/soi_KARNATAKA.zip')
    dbf = z.read('KARNATAKA/KARNATAKA.dbf')
    n, hlen, rlen = struct.unpack('<IHH', dbf[4:12])
    fields, i = [], 32
    while dbf[i] != 0x0D:
        fields.append((dbf[i:i + 11].split(b'\x00')[0].decode(), dbf[i + 16])); i += 32
    rows = []
    for r in range(n):
        rec, pos, o = dbf[hlen + r * rlen + 1: hlen + (r + 1) * rlen], 0, {}
        for name, ln in fields:
            o[name] = rec[pos:pos + ln].decode('latin1').strip(); pos += ln
        rows.append(o)
    shp = z.read('KARNATAKA/KARNATAKA.shp')
    off, k, locs = 100, 0, []
    mismatch, outside = Counter(), 0
    tal_by_d = {}
    for tk in taluks:
        tal_by_d.setdefault(tk['district_code'], []).append(tk)
    while off < len(shp) and k < n:
        clen = struct.unpack('>i', shp[off + 4: off + 8])[0] * 2
        body = shp[off + 8: off + 8 + clen]
        off += 8 + clen
        row = rows[k]; k += 1
        if struct.unpack('<i', body[:4])[0] not in (5, 15, 25):
            continue  # null shape; 15/25 = PolygonZ/PolygonM, same X/Y layout as Polygon
        nparts, npts = struct.unpack('<ii', body[36:44])
        parts = list(struct.unpack(f'<{nparts}i', body[44:44 + 4 * nparts])) + [npts]
        pts = struct.unpack(f'<{2 * npts}d', body[44 + 4 * nparts: 44 + 4 * nparts + 16 * npts])
        best = max((ring_area_centroid([(pts[2 * j], pts[2 * j + 1]) for j in range(parts[q], parts[q + 1])]) for q in range(nparts)), key=lambda a: abs(a[0]))
        lng, lat = lcc_inverse(*best[1])
        # Spatial join with official KSRSAC taluks (current boundaries), then compare with the SoI attribute district.
        tk = next((t for t in taluks if t['bbox'][0] <= lng <= t['bbox'][2] and t['bbox'][1] <= lat <= t['bbox'][3] and in_polys(lng, lat, t['polys'])), None)
        if tk is None:
            outside += 1
            continue
        d = districts[tk['district_code']]
        soi_d = SOI_DISTRICT.get(row['District'], row['District'])
        if soi_d != d['name']:
            mismatch[(soi_d, d['name'])] += 1
        name = re.sub(r'\s+', ' ', row['Vill_name']).strip()
        locs.append({'name': name.title() if name.isupper() else name, 'category': row['Vill_Cat'] or None, 'village_lgd': row['Vill_LGD'] or None,
                     'taluk': tk['name'], 'taluk_lgd': tk['lgd_code'], 'district': d['name'], 'district_code': d['lgd_code'], 'kgis_district_code': d['code'],
                     'soi_sub_district': row['Sub_dist'], 'lat': round(lat, 5), 'lng': round(lng, 5), 'area_m2': round(abs(best[0]))})

    import os
    os.makedirs(OUT, exist_ok=True)
    fc = lambda feats: {'type': 'FeatureCollection', 'features': feats}
    json.dump(fc([{'type': 'Feature', 'properties': {'name': d['name'], 'ksrsac_name': d['ksrsac_name'], 'kgis_code': d['code'], 'lgd_code': d['lgd_code'],
                   'derived_from_taluks': d['derived'], 'centroid': [round(d['centroid'][1], 5), round(d['centroid'][0], 5)],
                   'bbox': [round(v, 5) for v in d['bbox']]}, 'geometry': geom(d['polys'], 0.004)} for d in sorted(districts.values(), key=lambda x: x['name'])]),
              open(f'{OUT}/karnataka_districts.geojson', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    json.dump(fc([{'type': 'Feature', 'properties': {'name': t['name'], 'lgd_code': t['lgd_code'], 'kgis_code': t['code'], 'district': districts[t['district_code']]['name'],
                   'centroid': [round(centroid(t['polys'])[1], 5), round(centroid(t['polys'])[0], 5)], 'bbox': [round(v, 5) for v in t['bbox']]},
                   'geometry': geom(t['polys'], 0.006)} for t in taluks]),
              open(f'{OUT}/karnataka_taluks.geojson', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    json.dump(locs, open(f'{OUT}/karnataka_localities.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    manifest = {
        'processed_by': 'backend/scripts/geo/process_karnataka.py',
        'sources': [
            {'name': 'KSRSAC / KGIS district boundaries (KML)', 'url': 'https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/District/KML/District.zip',
             'portal': 'https://sujala3lri.karnataka.gov.in/', 'retrieved': '2026-11-29T00:38:00Z', 'file': 'data/geo/raw/ksrsac_District_KML.zip',
             'licence': 'Not stated on the download page; check the portal terms before redistribution.'},
            {'name': 'KSRSAC / KGIS taluk boundaries (KML)', 'url': 'https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/Taluk/KML/Taluk.zip',
             'portal': 'https://sujala3lri.karnataka.gov.in/', 'retrieved': '2026-11-29T00:38:00Z', 'file': 'data/geo/raw/ksrsac_Taluk_KML.zip',
             'licence': 'Not stated on the download page; check the portal terms before redistribution.'},
            {'name': 'Survey of India village boundary database - Karnataka (shapefile)', 'url': 'https://surveyofindia.gov.in/documents/KARNATAKA.zip',
             'portal': 'https://surveyofindia.gov.in/pages/village-boundary-data-base-of-entire-india', 'retrieved': '2026-11-29T00:38:00Z',
             'file': 'data/geo/raw/soi_KARNATAKA.zip', 'licence': 'Not stated on the download page (site Terms & Conditions apply).'},
        ],
        'not_obtained': [
            {'name': 'Local Government Directory (data.gov.in / lgdirectory.gov.in)', 'reason': 'Downloads need an API key or a CAPTCHA form; not automated. LGD codes were taken from the KSRSAC attributes instead.'},
            {'name': 'GeoSadak PMGSY open data', 'reason': 'https://geosadak-pmgsy.nic.in/opendata did not respond (timeout) from this machine on 2026-11-29.'},
            {'name': 'Karnataka PWD road layers', 'reason': 'https://pwd.karnataka.gov.in/ did not respond (timeout); no road-network layer was imported.'},
            {'name': 'Karnataka Economic Survey', 'reason': 'Not used: it does not contain comparable district road-grievance performance data.'},
        ],
        'counts': {'districts': len(districts), 'districts_derived_from_taluks': [d['name'] for d in districts.values() if d['derived']], 'taluks': len(taluks),
                   'soi_village_records': n, 'localities_with_centroid': len(locs), 'soi_points_outside_ksrsac_taluks': outside},
        'validation': {
            'taluk_centroid_outside_parent_district': taluk_issues,
            'soi_district_attribute_vs_ksrsac_spatial_district_mismatches': sum(mismatch.values()),
            'top_mismatches': [{'soi': a, 'ksrsac': b, 'n': c} for (a, b), c in mismatch.most_common(10)],
            'note': 'District for each locality comes from the point-in-polygon join with current KSRSAC taluks; SoI attributes predate some boundary changes.',
            'soi_dist_code_note': 'SoI "Dist_LGD" values (e.g. 555 Belagavi) differ from KSRSAC LGD_DistrictCode (527); they appear to be Census 2011 codes. KSRSAC values are used as district_code.',
        },
        'coordinate_method': 'Locality coordinates are area-weighted centroids of the largest SoI village polygon ring, inverse-projected from LCC (WGS84) to latitude/longitude. Representative points, not addresses.',
        'simplification': 'Douglas-Peucker, tolerance 0.004 deg (districts) and 0.006 deg (taluks) for web display; originals are unchanged.',
    }
    json.dump(manifest, open(f'{OUT}/manifest.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps(manifest['counts'], ensure_ascii=False))
    print(json.dumps(manifest['validation'], ensure_ascii=False)[:1500])


if __name__ == '__main__':
    main()
