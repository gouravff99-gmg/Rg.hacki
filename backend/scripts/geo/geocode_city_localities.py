"""Representative coordinates for neighbourhoods inside the demo cities (not covered by the Survey of India village data).

Each name is geocoded once with OpenStreetMap Nominatim (1 request/second, per its usage policy) and KEPT ONLY if the point
falls inside the official KSRSAC polygon of the expected district. Results are cached in osm_city_localities.json, so the
demo dataset is reproducible offline. Usage: python -I geocode_city_localities.py <processed_dir>
"""
import json, os, sys, time, urllib.parse, urllib.request
from datetime import datetime, timezone

OUT = sys.argv[1]
# district (KSRSAC/app name) -> (city label used in the query, neighbourhood names)
CITIES = {
    'Bengaluru Urban': ('Bengaluru', ['Koramangala', 'Whitefield', 'Jayanagar', 'Yelahanka', 'Hebbal', 'Marathahalli', 'Electronic City', 'Rajajinagar',
                                      'Indiranagar', 'Banashankari', 'Krishnarajapuram', 'Malleshwaram', 'BTM Layout', 'HSR Layout']),
    'Mysuru': ('Mysuru', ['Kuvempunagar', 'Saraswathipuram', 'Vijayanagar', 'Bannimantap', 'Gokulam', 'Hebbal']),
    'Belagavi': ('Belagavi', ['Tilakwadi', 'Shahapur', 'Sadashiv Nagar', 'Angol', 'Vadgaon']),
    'Davanagere': ('Davanagere', ['Vidyanagar', 'P J Extension', 'Nittuvalli', 'Vinobanagar', 'Saraswathi Nagar']),
    'Dharwad': ('Hubballi', ['Vidyanagar', 'Keshwapur', 'Gokul Road', 'Old Hubli', 'Navanagar', 'Saptapur']),
    'Dakshina Kannada': ('Mangaluru', ['Kadri', 'Hampankatta', 'Kankanady', 'Surathkal', 'Bejai', 'Urwa']),
    'Ballari': ('Ballari', ['Cowl Bazar', 'Gandhinagar', 'Parvathi Nagar', 'Kappagal Road']),
    'Shivamogga': ('Shivamogga', ['Vinobanagar', 'Durgigudi', 'Gopala', 'Gandhi Nagar']),
    'Tumakuru': ('Tumakuru', ['SIT Extension', 'Batawadi', 'Kyathasandra', 'Ashok Nagar']),
    'Kalaburagi': ('Kalaburagi', ['Jewargi Colony', 'Brahmapur', 'Shah Bazar', 'Aiwan-E-Shahi Area']),
}
UA = 'JanSuvidha-demo-dataset/1.0 (one-off geocoding of public place names)'


def pir(x, y, r):
    inside = False
    for (x1, y1), (x2, y2) in zip(r, r[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def main():
    districts = {f['properties']['name']: f['geometry']['coordinates'] for f in json.load(open(f'{OUT}/karnataka_districts.geojson', encoding='utf-8'))['features']}
    cache_file = f'{OUT}/osm_city_localities.json'
    cache = json.load(open(cache_file, encoding='utf-8')) if os.path.exists(cache_file) else {'retrieved': None, 'accepted': [], 'rejected': []}
    done = {(x['district'], x['query_name']) for x in cache['accepted'] + cache['rejected']}
    for district, (city, names) in CITIES.items():
        for name in names:
            if (district, name) in done:
                continue
            q = urllib.parse.urlencode({'q': f'{name}, {city}, Karnataka, India', 'format': 'jsonv2', 'limit': 1, 'addressdetails': 1, 'countrycodes': 'in'})
            req = urllib.request.Request(f'https://nominatim.openstreetmap.org/search?{q}', headers={'User-Agent': UA})
            try:
                res = json.load(urllib.request.urlopen(req, timeout=20))
            except Exception as e:  # network problem: record and continue
                cache['rejected'].append({'district': district, 'query_name': name, 'reason': f'request failed: {e}'})
                time.sleep(1.1); continue
            time.sleep(1.1)
            if not res:
                cache['rejected'].append({'district': district, 'query_name': name, 'reason': 'not found'}); continue
            r = res[0]
            lat, lng = float(r['lat']), float(r['lon'])
            if not any(pir(lng, lat, poly[0]) for poly in districts[district]):
                cache['rejected'].append({'district': district, 'query_name': name, 'reason': f'result outside the official {district} district polygon', 'lat': lat, 'lng': lng}); continue
            cache['accepted'].append({'district': district, 'city': city, 'query_name': name, 'name': name, 'lat': round(lat, 5), 'lng': round(lng, 5),
                                      'osm_type': r.get('osm_type'), 'osm_id': r.get('osm_id'), 'osm_display_name': r.get('display_name')})
    cache['retrieved'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    cache['source'] = 'OpenStreetMap Nominatim (data (c) OpenStreetMap contributors, ODbL 1.0)'
    json.dump(cache, open(cache_file, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f"accepted {len(cache['accepted'])}, rejected {len(cache['rejected'])}")
    for x in cache['rejected']:
        print('  rejected:', x['district'], '-', x['query_name'], '-', x['reason'])


if __name__ == '__main__':
    main()
