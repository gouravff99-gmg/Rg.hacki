# Karnataka road complaints — DEMO DATA

**DEMO DATA — SYNTHETIC RECORDS FOR PRODUCT DEMONSTRATION.** Every record has `is_demo = true` and
`source_type = "synthetic_demo"`. These are **not** real citizen complaints, **not** government statistics, and the
coordinates are **not** exact damage locations.

| | |
|---|---|
| Files | `karnataka_road_complaints_demo.json` (`{metadata, records}`), `karnataka_road_complaints_demo.csv` (same records) |
| Records | 1,238 |
| Coverage | all 31 current Karnataka districts, 123 taluks, 209 localities |
| Version / seed | 1.0.0 / 20261129 (re-running the generator gives identical files) |
| As-of date | 2026-11-28 18:00 UTC (fixed, so statuses do not drift) |
| Generator | `backend/scripts/geo/generate_demo_dataset.py` |
| Used by | the demo layer of the Karnataka heatmap **and** demo district analytics (one dataset for both) |

Real citizen complaints stay in the application database (`backend/data/civitrace.db`) and are never mixed with these records.

## What is real and what is synthetic

| Real (verified) | Synthetic |
|---|---|
| District names, LGD district codes, district & taluk boundaries (KSRSAC) | complaint IDs, categories, descriptions, severity, priority |
| Village / town names and their polygon centroids (Survey of India) | statuses, dates, resolution times, reopen flags |
| City neighbourhood points (OpenStreetMap, each checked inside the official district polygon) | how many complaints fall in each locality |
| Department routing (the app's own Rule Engine mapping, demo configuration) | |

## Geographic sources (retrieved 2026-11-29)

| Source | URL | Used for |
|---|---|---|
| KSRSAC / KGIS district boundaries (KML), last edited 09-Feb-2026 | https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/District/KML/District.zip (linked from https://sujala3lri.karnataka.gov.in/) | 30 district polygons, LGD district codes |
| KSRSAC / KGIS taluk boundaries (KML) | https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/Taluk/KML/Taluk.zip | 239 taluk polygons, LGD taluk codes |
| Survey of India village boundary database — Karnataka (shapefile) | https://surveyofindia.gov.in/documents/KARNATAKA.zip | 31,024 villages/towns, names, LGD village codes, centroids |
| OpenStreetMap Nominatim (© OpenStreetMap contributors, ODbL) | https://nominatim.openstreetmap.org | 46 neighbourhood points in 10 cities (BBMP and other corporation interiors are not in the SoI data) |

Licences: neither government download page states a dataset licence (the Survey of India site has generic Terms &
Conditions). Check the portals' terms before redistributing the raw files. Originals are kept unmodified in
`data/geo/raw/` (not committed); processed files are in `data/geo/processed/` with a `manifest.json`.

Not obtained: the Local Government Directory (download needs an API key or CAPTCHA form), GeoSadak PMGSY open data and
Karnataka PWD (both timed out from this machine on 2026-11-29). No road-network layer is included. No Karnataka Economic
Survey figures are used: it has no comparable district road-grievance performance data.

## Coordinate methodology

- Survey of India villages: area-weighted centroid of the largest polygon ring, converted from the file's Lambert
  Conformal Conic projection (WGS84, central meridian 80°, standard parallels 12.472944° / 35.172806°) to latitude/longitude.
- OSM neighbourhoods: the geocoder's point, kept only if it lies inside the official KSRSAC polygon of the expected district;
  12 of 58 names were not found and were dropped (listed in `data/geo/processed/osm_city_localities.json`).
- Each synthetic record is placed at a deterministic random point within 250–900 m of its locality's representative point
  (the radius scales with the village's size). The point shows *which locality*, never *where on the road*.

## Validation (from `data/geo/processed/manifest.json`)

- 30,958 of 31,024 Survey of India centroids fall inside a KSRSAC taluk (66 lie in boundary slivers/outside and are skipped).
- Only 6 villages disagree between the SoI district attribute and the spatial KSRSAC district (all along district borders).
- Bengaluru South (Ramanagara) has taluks but no polygon in the KSRSAC district layer; its outline is built from its 5 taluks.
- 2 taluk centroids fall outside the polygon of their attributed district: Gajendragad (irregular shape) and Hosapete
  (the KSRSAC district and taluk layers disagree along the Ballari–Vijayanagara split). Source data is left as published.
- SoI `Dist_LGD` values (e.g. 555 for Belagavi) differ from KSRSAC `LGD_DistrictCode` (527); they appear to be Census 2011
  codes. `district_code` in this dataset uses the KSRSAC LGD codes.

## Fields

`complaint_id, state, district, district_code, taluk, locality, village_or_city, latitude, longitude, road_type,
complaint_category, complaint_description, severity, priority, complaint_status, reported_date, resolved_date,
sla_due_date, assigned_department, reopened_count, coordinate_source, source_type, is_demo, dataset_version`

- Categories: Pothole, Road crack, Damaged surface, Waterlogging, Road erosion, Damaged shoulder, Other road damage.
- Statuses: Submitted, Assigned, In Progress, Resolved, Overdue (open and past `sla_due_date`).
- Severity: Low, Medium, High, Critical. SLA hours follow the app's demo SLA table (336/168/72/24).
- `assigned_department` uses the Rule Engine's road-type routing (demo configuration, not official jurisdiction).

## Regenerate

```
python -I backend/scripts/geo/process_karnataka.py data/geo/raw data/geo/processed
python -I backend/scripts/geo/geocode_city_localities.py data/geo/processed   # uses its cache; no requests if complete
python -I backend/scripts/geo/generate_demo_dataset.py .
```
