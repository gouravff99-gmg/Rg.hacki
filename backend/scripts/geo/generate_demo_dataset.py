"""Generate THE single synthetic Karnataka road-complaint dataset used by the demo heatmap and demo analytics.

Reproducible (fixed seed, fixed as-of date). Geography is real and verified (KSRSAC districts/taluks, Survey of India village
centroids, OSM neighbourhoods checked against district polygons); complaint events are SYNTHETIC.
Usage: python -I generate_demo_dataset.py <repo_root>
Writes data/karnataka_road_complaints_demo.json, data/karnataka_road_complaints_demo.csv
"""
import csv, json, math, random, sys
from datetime import datetime, timedelta, timezone

ROOT = sys.argv[1]
P = f'{ROOT}/data/geo/processed'
SEED, VERSION = 20261129, '1.0.0'
AS_OF = datetime(2026, 11, 28, 18, 0, tzinfo=timezone.utc)  # fixed, so the file never changes between runs
rng = random.Random(SEED)

# Same routing as the app's Rule Engine (backend/src/rules/road_rules.json + seeded departments).
RULES = json.load(open(f'{ROOT}/backend/src/rules/road_rules.json', encoding='utf-8'))
DEPT_BY_CODE = {code: name for name, code, _ in RULES['departments']}
DEPT_BY_CODE.update({'RDI': 'Roads & Infrastructure', 'DSW': 'Drainage & Sewerage'})
SLA_HOURS = {'Low': 336, 'Medium': 168, 'High': 72, 'Critical': 24}  # app demo SLA table (low/medium/high/critical)

CATEGORIES = [('Pothole', 30), ('Road crack', 18), ('Damaged surface', 14), ('Waterlogging', 13), ('Road erosion', 9), ('Damaged shoulder', 8), ('Other road damage', 8)]
COASTAL = {'Dakshina Kannada', 'Udupi', 'Uttara Kannada'}
TEXT = {
    'Pothole': ['Large pothole on the main road near {l}; two-wheelers are swerving to avoid it.', 'Several potholes on the stretch through {l}, getting deeper after rain.'],
    'Road crack': ['Long cracks across the road surface in {l}.', 'Interconnected cracks on the road near {l}; the surface is starting to break up.'],
    'Damaged surface': ['Road surface worn out and broken in {l}; loose gravel on the carriageway.', 'Patchwork on the road in {l} has failed and the surface is uneven.'],
    'Waterlogging': ['Water stagnates on the road in {l} after every rain; the drain appears blocked.', 'Road near {l} floods during rain, hiding potholes under water.'],
    'Road erosion': ['Road edge washed away near {l}; part of the carriageway has eroded.', 'Rain has eroded the road surface in {l}.'],
    'Damaged shoulder': ['Road shoulder broken with a steep edge drop near {l}.', 'Shoulder eroded beside the road in {l}; vehicles cannot pull over safely.'],
    'Other road damage': ['Damaged road near {l}; needs inspection.', 'Broken road infrastructure reported in {l}.'],
}
DEMO_CITIES = {'Bengaluru Urban': 190, 'Mysuru': 60, 'Belagavi': 55, 'Davanagere': 50, 'Dharwad': 55, 'Dakshina Kannada': 55, 'Ballari': 45, 'Shivamogga': 45,
               'Tumakuru': 45, 'Kalaburagi': 50}
OTHER_DISTRICT_RECORDS = 28


def weighted(items):
    tot = sum(w for _, w in items); x = rng.uniform(0, tot)
    for v, w in items:
        x -= w
        if x <= 0:
            return v
    return items[-1][0]


def pir(x, y, r):
    inside = False
    for (x1, y1), (x2, y2) in zip(r, r[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def clean_name(n):
    for suffix in [' (M Corp.)', ' (M Corp)', ' (M.Corp)', ' (CMC)', ' (TMC)', ' (TP)', ' (CT)', ' (OG)', ' (CB)', ' (Rural)', ' (M)']:
        n = n.replace(suffix, '')
    return n.strip()


def main():
    dists = {f['properties']['name']: f for f in json.load(open(f'{P}/karnataka_districts.geojson', encoding='utf-8'))['features']}
    taluks = json.load(open(f'{P}/karnataka_taluks.geojson', encoding='utf-8'))['features']
    villages = json.load(open(f'{P}/karnataka_localities.json', encoding='utf-8'))
    osm = json.load(open(f'{P}/osm_city_localities.json', encoding='utf-8'))
    assert len(dists) == 31, f'expected 31 districts, got {len(dists)}'

    def taluk_of(lat, lng, district):
        for t in taluks:
            if t['properties']['district'] == district:
                b = t['properties']['bbox']
                if b[0] <= lng <= b[2] and b[1] <= lat <= b[3] and any(pir(lng, lat, poly[0]) for poly in t['geometry']['coordinates']):
                    return t['properties']['name']
        # point in a gap left by boundary simplification: nearest taluk centroid within the same district
        same = [t for t in taluks if t['properties']['district'] == district]
        return min(same, key=lambda t: (t['properties']['centroid'][0] - lat) ** 2 + (t['properties']['centroid'][1] - lng) ** 2)['properties']['name'] if same else None

    # ---- localities per district: verified names + representative centroids ----
    places = {}
    for d in dists:
        chosen = []
        for o in [o for o in osm['accepted'] if o['district'] == d]:
            chosen.append({'locality': o['name'], 'village_or_city': o['city'], 'taluk': taluk_of(o['lat'], o['lng'], d), 'lat': o['lat'], 'lng': o['lng'],
                           'urban': True, 'coordinate_source': 'openstreetmap_neighbourhood_point', 'jitter_m': 450})
        vs = [v for v in villages if v['district'] == d]
        urban = sorted([v for v in vs if v['category'] in ('URB', 'PURB', 'OTH') or '(CT)' in v['name'] or 'Corp' in v['name'] or '(CMC)' in v['name'] or '(TMC)' in v['name']],
                       key=lambda v: -v['area_m2'])
        rural = sorted([v for v in vs if v not in urban], key=lambda v: -v['area_m2'])
        # demo cities: their neighbourhoods + 3 official towns; other districts: 6 official towns/villages
        limit = max(8, len(chosen) + 3) if d in DEMO_CITIES else 6
        seen = {c['locality'] for c in chosen}
        for v in urban[:12] + rural[:12]:
            if len(chosen) >= limit:
                break
            name = clean_name(v['name'])
            if name in seen or not name:
                continue
            seen.add(name)
            is_urban = v in urban
            chosen.append({'locality': name, 'village_or_city': name, 'taluk': v['taluk'], 'lat': v['lat'], 'lng': v['lng'], 'urban': is_urban,
                           'coordinate_source': 'survey_of_india_village_centroid', 'village_lgd': v['village_lgd'],
                           'jitter_m': min(900, max(250, int(math.sqrt(v['area_m2']) / 4)))})
        places[d] = chosen

    # ---- synthetic events ----
    skill = {d: 0.35 + rng.random() * 0.55 for d in dists}  # hidden per-district efficiency, so analytics differ
    records = []
    for d in sorted(dists):
        n = DEMO_CITIES.get(d, OTHER_DISTRICT_RECORDS)
        locs = places[d]
        weights = [1 / (i + 1) ** 1.1 for i in range(len(locs))]  # a few hotspots per district (Zipf)
        for _ in range(n):
            loc = rng.choices(locs, weights)[0]
            cat = weighted([(c, w * (2.2 if c == 'Waterlogging' and d in COASTAL else 1)) for c, w in CATEGORIES])
            sev = weighted([('Low', 25), ('Medium', 40), ('High', 27), ('Critical', 8)])
            road = 'municipal_road' if loc['urban'] else weighted([('rural_road', 70), ('state_road', 22), ('national_highway', 8)])
            if loc['urban'] and rng.random() < 0.12:
                road = weighted([('state_road', 70), ('national_highway', 30)])
            code = RULES['road_types'][road]['department_code']
            if cat == 'Waterlogging' and road == 'municipal_road':
                code = 'DSW'  # same exception as the Rule Engine: drainage on city roads
            # more recent reports than old ones (a live system's open queue is mostly recent)
            age_days = min(180.0, 0.2 + rng.expovariate(1 / 40))
            reported = AS_OF - timedelta(days=age_days, hours=rng.uniform(0, 23))
            due = reported + timedelta(hours=SLA_HOURS[sev])
            k = skill[d]
            resolved_at = None
            # older complaints are more likely to have been resolved; efficient districts resolve more
            if rng.random() < (0.45 + 0.5 * k) * min(1.0, 0.25 + age_days / 20):
                took = SLA_HOURS[sev] * (0.25 + (1.3 - k) * rng.random() * 1.6)
                if reported + timedelta(hours=took) < AS_OF:
                    resolved_at = reported + timedelta(hours=took)
            if resolved_at:
                status = 'Resolved'
            elif due < AS_OF:
                status = 'Overdue'
            else:
                status = weighted([('Submitted', 25), ('Assigned', 35), ('In Progress', 40)])
            # jitter: a representative point near the locality centroid, never an exact damage location
            ang, dist_m = rng.uniform(0, 2 * math.pi), loc['jitter_m'] * math.sqrt(rng.random())
            lat = loc['lat'] + dist_m * math.cos(ang) / 111320
            lng = loc['lng'] + dist_m * math.sin(ang) / (111320 * math.cos(math.radians(loc['lat'])))
            records.append({
                'state': 'Karnataka', 'district': d, 'district_code': dists[d]['properties']['lgd_code'], 'taluk': loc['taluk'], 'locality': loc['locality'],
                'village_or_city': loc['village_or_city'], 'latitude': round(lat, 5), 'longitude': round(lng, 5), 'road_type': road,
                'complaint_category': cat, 'complaint_description': rng.choice(TEXT[cat]).format(l=loc['locality']), 'severity': sev,
                'priority': {'Low': 'low', 'Medium': 'medium', 'High': 'high', 'Critical': 'critical'}[sev], 'complaint_status': status,
                'reported_date': reported.strftime('%Y-%m-%dT%H:%M:%SZ'), 'resolved_date': resolved_at.strftime('%Y-%m-%dT%H:%M:%SZ') if resolved_at else None,
                'sla_due_date': due.strftime('%Y-%m-%dT%H:%M:%SZ'), 'assigned_department': DEPT_BY_CODE[code],
                'reopened_count': 1 if resolved_at and rng.random() < (1 - k) * 0.18 else 0,
                'coordinate_source': loc['coordinate_source'], 'source_type': 'synthetic_demo', 'is_demo': True, 'dataset_version': VERSION,
            })
    records.sort(key=lambda r: r['reported_date'])
    for i, r in enumerate(records, 1):
        r['complaint_id'] = f'DEMO-KA-{i:05d}'
    order = ['complaint_id', 'state', 'district', 'district_code', 'taluk', 'locality', 'village_or_city', 'latitude', 'longitude', 'road_type', 'complaint_category',
             'complaint_description', 'severity', 'priority', 'complaint_status', 'reported_date', 'resolved_date', 'sla_due_date', 'assigned_department', 'reopened_count',
             'coordinate_source', 'source_type', 'is_demo', 'dataset_version']
    records = [{k: r[k] for k in order} for r in records]
    meta = {'name': 'Karnataka road complaints — DEMO DATA', 'label': 'DEMO DATA — SYNTHETIC RECORDS FOR PRODUCT DEMONSTRATION', 'version': VERSION,
            'seed': SEED, 'as_of': AS_OF.strftime('%Y-%m-%dT%H:%M:%SZ'), 'records': len(records), 'districts': len({r['district'] for r in records}),
            'localities': len({(r['district'], r['locality']) for r in records}), 'taluks': len({(r['district'], r['taluk']) for r in records if r['taluk']}),
            'generator': 'backend/scripts/geo/generate_demo_dataset.py', 'readme': 'data/DATASET_README.md'}
    json.dump({'metadata': meta, 'records': records}, open(f'{ROOT}/data/karnataka_road_complaints_demo.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    with open(f'{ROOT}/data/karnataka_road_complaints_demo.csv', 'w', newline='', encoding='utf-8') as fh:
        w = csv.DictWriter(fh, fieldnames=order); w.writeheader(); w.writerows(records)
    # self-check
    assert all(r['is_demo'] for r in records) and meta['districts'] == 31 and 1000 <= len(records) <= 1500
    print(json.dumps(meta, ensure_ascii=False))
    from collections import Counter
    print('status', Counter(r['complaint_status'] for r in records)); print('category', Counter(r['complaint_category'] for r in records))
    print('per district', sorted(Counter(r['district'] for r in records).items(), key=lambda x: -x[1])[:12])
    print('missing taluk', sum(1 for r in records if not r['taluk']))


if __name__ == '__main__':
    main()
