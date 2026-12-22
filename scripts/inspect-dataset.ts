import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { detectSuspiciousCatalogueText } from '../packages/domain/src/security.js';

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

const root = path.resolve(process.cwd());
const datasetDir = path.join(root, '.work', 'dataset', 'twiggy_genie_v1');

if (!existsSync(datasetDir)) {
  console.error(`Dataset working directory not found at ${datasetDir}. Extract the source ZIP into .work/dataset/ first.`);
  process.exit(1);
}

const restaurants: RawRestaurant[] = JSON.parse(readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8'));
const dishes: RawDish[] = JSON.parse(readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8'));
const intents = JSON.parse(readFileSync(path.join(datasetDir, 'intents.json'), 'utf8')) as unknown[];

const rIds = new Set<string>();
const dupRestaurants: string[] = [];
const injections: Array<{ id: string; name: string; description: string }> = [];

for (const r of restaurants) {
  if (rIds.has(r.id)) dupRestaurants.push(r.id);
  rIds.add(r.id);
  if (detectSuspiciousCatalogueText(r.description)) {
    injections.push({ id: r.id, name: r.name, description: r.description });
  }
}

const dIds = new Set<string>();
const dupDishes: string[] = [];
const orphanDishes: string[] = [];
for (const d of dishes) {
  if (dIds.has(d.id)) dupDishes.push(d.id);
  dIds.add(d.id);
  if (!rIds.has(d.restaurant_id)) orphanDishes.push(d.id);
}

const summary = {
  inspected_at: new Date().toISOString(),
  source_dir: datasetDir,
  counts: {
    restaurants: restaurants.length,
    dishes: dishes.length,
    intents: intents.length,
  },
  duplicates: {
    restaurants: dupRestaurants,
    dishes: dupDishes,
  },
  orphan_dishes: orphanDishes,
  closed_restaurants: restaurants.filter((r) => !r.is_open).map((r) => ({ id: r.id, name: r.name, city: r.city })),
  prompt_injections_found: injections,
};

const outDir = path.join(root, '.work', 'reports');
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'dataset-inspection.json'), JSON.stringify(summary, null, 2));

console.log(JSON.stringify(summary, null, 2));
