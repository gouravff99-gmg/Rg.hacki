// Master list of Karnataka's 31 districts: one source for the database seed, the demo dataset, the API and the map.
// Names and KGIS codes match the official KSRSAC boundary file (data/geo/processed/karnataka_districts.geojson), so
// every district joins to exactly one polygon. Ramanagara was renamed Bengaluru South in 2025: it is ONE district,
// listed once under its current name with the former name kept for search.
export const KARNATAKA_DISTRICTS = [
  ['Belagavi', '01', ['Belgaum']], ['Bagalkote', '02', ['Bagalkot']], ['Vijayapura', '03', ['Bijapur']], ['Kalaburagi', '04', ['Gulbarga']],
  ['Bidar', '05', []], ['Raichur', '06', []], ['Koppal', '07', []], ['Gadag', '08', []], ['Dharwad', '09', ['Hubballi-Dharwad']],
  ['Uttara Kannada', '10', ['Karwar']], ['Haveri', '11', []], ['Ballari', '12', ['Bellary']], ['Chitradurga', '13', []],
  ['Davanagere', '14', ['Davangere']], ['Shivamogga', '15', ['Shimoga']], ['Udupi', '16', []], ['Chikkamagaluru', '17', ['Chikmagalur']],
  ['Tumakuru', '18', ['Tumkur']], ['Kolar', '19', []], ['Bengaluru Urban', '20', ['Bangalore Urban', 'Bangalore', 'Bengaluru']],
  ['Bengaluru Rural', '21', ['Bangalore Rural']], ['Mandya', '22', []], ['Hassan', '23', []], ['Dakshina Kannada', '24', ['Mangaluru', 'Mangalore']],
  ['Kodagu', '25', ['Coorg']], ['Mysuru', '26', ['Mysore']], ['Chamarajanagar', '27', ['Chamarajanagara']], ['Chikkaballapura', '28', ['Chikballapur']],
  ['Bengaluru South (Ramanagara)', '29', ['Bengaluru South', 'Ramanagara', 'Ramanagaram']], ['Yadgir', '30', ['Yadagiri']], ['Vijayanagara', '31', ['Hosapete']],
].map(([name, kgis, aliases]) => ({ code: `KA-${kgis}`, name, kgis_code: kgis, aliases }));

export const DISTRICT_NAMES = KARNATAKA_DISTRICTS.map((d) => d.name);
const byName = new Map(KARNATAKA_DISTRICTS.map((d) => [d.name, d]));
export const districtByName = (name) => byName.get(name) || null;
