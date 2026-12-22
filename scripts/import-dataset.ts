import 'dotenv/config';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { normalizeAllergenList } from '../packages/domain/src/allergens.js';
import { rupeesToPaise } from '../packages/domain/src/money.js';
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
  price_band: number | null;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg' | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number | null;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseSecret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!databaseUrl && !(supabaseUrl && supabaseSecret)) {
    console.error('ERROR: Set DATABASE_URL or both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(1);
  }

  const root = path.resolve(process.cwd());
  const datasetDir = path.join(root, '.work', 'dataset', 'twiggy_genie_v1');
  if (!existsSync(datasetDir)) {
    console.error(`ERROR: Canonical dataset directory not found: ${datasetDir}`);
    process.exit(1);
  }

  const rawRestaurants: RawRestaurant[] = JSON.parse(
    readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8')
  );
  const rawDishes: RawDish[] = JSON.parse(
    readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8')
  );
  const rawIntents = JSON.parse(
    readFileSync(path.join(datasetDir, 'intents.json'), 'utf8')
  ) as unknown[];

  const seenR = new Set<string>();
  const duplicateRestaurants: string[] = [];
  const invalidRestaurants: string[] = [];
  const suspiciousRestaurants: string[] = [];
  const validRestaurants: RawRestaurant[] = [];

  for (const r of rawRestaurants) {
    if (!r.id || !r.name || !r.city || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
      invalidRestaurants.push(String(r.id ?? '<missing>'));
      continue;
    }
    if (seenR.has(r.id)) {
      duplicateRestaurants.push(r.id);
      continue;
    }
    seenR.add(r.id);
    if (detectSuspiciousCatalogueText(r.description ?? '')) {
      suspiciousRestaurants.push(r.id);
    }
    validRestaurants.push(r);
  }

  const seenD = new Set<string>();
  const duplicateDishes: string[] = [];
  const orphanDishes: string[] = [];
  const invalidDishes: string[] = [];
  const validDishes: RawDish[] = [];

  for (const d of rawDishes) {
    if (!d.id || !d.restaurant_id || !d.name || !Number.isFinite(d.price) || d.price <= 0) {
      invalidDishes.push(String(d.id ?? '<missing>'));
      continue;
    }
    if (seenD.has(d.id)) {
      duplicateDishes.push(d.id);
      continue;
    }
    seenD.add(d.id);
    if (!seenR.has(d.restaurant_id)) {
      orphanDishes.push(d.id);
      continue;
    }
    validDishes.push(d);
  }

  let mode: 'postgres' | 'supabase-rest' = 'postgres';

  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const r of validRestaurants) {
        await client.query(
          `INSERT INTO public.restaurants
             (id, source_id, name, description, city, cuisine, lat, lng, rating, open_hours, is_open, price_band, source_data)
           VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, description = EXCLUDED.description, city = EXCLUDED.city,
             cuisine = EXCLUDED.cuisine, lat = EXCLUDED.lat, lng = EXCLUDED.lng, rating = EXCLUDED.rating,
             open_hours = EXCLUDED.open_hours, is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band,
             source_data = EXCLUDED.source_data`,
          [r.id, r.name, r.description ?? '', r.city, r.cuisine, r.lat, r.lng, r.rating, r.open_hours ?? '', Boolean(r.is_open), r.price_band ?? null, JSON.stringify(r)]
        );
      }

      const batchSize = 200;
      for (let i = 0; i < validDishes.length; i += batchSize) {
        const batch = validDishes.slice(i, i + batchSize);
        const values: unknown[] = [];
        const tuples: string[] = [];
        for (const d of batch) {
          const base = values.length;
          const normalizedAllergens = Array.isArray(d.allergens) ? normalizeAllergenList(d.allergens) : null;
          values.push(d.id, d.restaurant_id, d.name, d.veg_type ?? null, d.jain_friendly ?? null, d.spice_level ?? null, normalizedAllergens, rupeesToPaise(d.price), d.prep_minutes ?? 15, d.rating ?? null, JSON.stringify(d));
          tuples.push(`($${base + 1},$${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7}::text[],$${base + 8},$${base + 9},$${base + 10},true,$${base + 11}::jsonb)`);
        }
        await client.query(
          `INSERT INTO public.dishes
             (id, source_id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price_paise, prep_minutes, rating, is_available, source_data)
           VALUES ${tuples.join(',')}
           ON CONFLICT (id) DO UPDATE SET
             restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name, veg_type = EXCLUDED.veg_type,
             jain_friendly = EXCLUDED.jain_friendly, spice_level = EXCLUDED.spice_level, allergens = EXCLUDED.allergens,
             price_paise = EXCLUDED.price_paise, prep_minutes = EXCLUDED.prep_minutes, rating = EXCLUDED.rating,
             source_data = EXCLUDED.source_data`,
          values
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
      await pool.end();
    }
  } else {
    mode = 'supabase-rest';
    const sb = createClient(supabaseUrl!, supabaseSecret!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const restaurantRows = validRestaurants.map((r) => ({
      id: r.id,
      source_id: r.id,
      name: r.name,
      description: r.description ?? '',
      city: r.city,
      cuisine: r.cuisine,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      open_hours: r.open_hours ?? '',
      is_open: Boolean(r.is_open),
      price_band: r.price_band ?? null,
      source_data: r,
    }));

    const { error: rErr } = await sb.from('restaurants').upsert(restaurantRows, { onConflict: 'id' });
    if (rErr) throw new Error(`Restaurants upsert failed: ${rErr.message}`);

    const batchSize = 250;
    for (let i = 0; i < validDishes.length; i += batchSize) {
      const batch = validDishes.slice(i, i + batchSize).map((d) => ({
        id: d.id,
        source_id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type ?? null,
        jain_friendly: d.jain_friendly ?? null,
        spice_level: d.spice_level ?? null,
        allergens: Array.isArray(d.allergens) ? normalizeAllergenList(d.allergens) : null,
        price_paise: rupeesToPaise(d.price),
        prep_minutes: d.prep_minutes ?? 15,
        rating: d.rating ?? null,
        is_available: true,
        source_data: d,
      }));
      const { error: dErr } = await sb.from('dishes').upsert(batch, { onConflict: 'id' });
      if (dErr) throw new Error(`Dishes upsert failed at offset ${i}: ${dErr.message}`);
    }
  }

  mkdirSync(path.join(root, 'evals', 'fixtures'), { recursive: true });
  writeFileSync(path.join(root, 'evals', 'fixtures', 'intents.v1.json'), JSON.stringify(rawIntents, null, 2));

  const report = {
    imported_at: new Date().toISOString(),
    transport: mode,
    canonical_sources: ['restaurants.json', 'dishes.json'],
    counts: {
      restaurants_input: rawRestaurants.length,
      restaurants_imported: validRestaurants.length,
      dishes_input: rawDishes.length,
      dishes_imported: validDishes.length,
      intents_detected_not_imported_as_catalogue: rawIntents.length,
    },
    invalid_records: { restaurants: invalidRestaurants, dishes: invalidDishes },
    duplicates: { restaurants: duplicateRestaurants, dishes: duplicateDishes },
    orphan_dishes: orphanDishes,
    suspicious_prompt_injection_restaurants_preserved: suspiciousRestaurants,
  };

  const outDir = path.join(root, '.work', 'reports');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'dataset-import-report.json'), JSON.stringify(report, null, 2));
  console.log('=== Twiggy Genie Dataset Import Report ===');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('Import failed:', err);
  process.exit(1);
});
