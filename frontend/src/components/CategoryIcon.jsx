import { Road, Trash2, Droplets, Lightbulb, Waves, Siren, Toilet, Landmark, CircleHelp } from 'lucide-react';

// One icon per complaint category (Lucide, consistent stroke). Falls back to a neutral help icon.
const ICONS = {
  'roads-and-potholes': Road, 'waste-management': Trash2, 'water-supply': Droplets, 'street-lighting': Lightbulb,
  'drainage-and-sewage': Waves, 'public-safety': Siren, sanitation: Toilet, 'public-infrastructure': Landmark,
};
export function CategoryIcon({ slug, size = 16, ...rest }) {
  const I = ICONS[slug] || CircleHelp;
  return <I size={size} strokeWidth={1.75} aria-hidden {...rest} />;
}
