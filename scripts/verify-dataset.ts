import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseSecret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      const rCount = await pool.query('SELECT count(*)::int AS cnt FROM public.restaurants');
      const dCount = await pool.query('SELECT count(*)::int AS cnt FROM public.dishes');
      const orphans = await pool.query(
        'SELECT count(*)::int AS cnt FROM public.dishes d LEFT JOIN public.restaurants r ON r.id = d.restaurant_id WHERE r.id IS NULL'
      );
      const byCity = await pool.query(
        'SELECT city, count(*)::int AS restaurants FROM public.restaurants GROUP BY city ORDER BY city'
      );
      const closed = await pool.query(
        'SELECT id, name, city FROM public.restaurants WHERE is_open = false ORDER BY id'
      );
      const r001 = await pool.query('SELECT id, name, city, is_open FROM public.restaurants WHERE id = $1', ['R001']);
      const d0001 = await pool.query('SELECT id, restaurant_id, name, price_paise, veg_type FROM public.dishes WHERE id = $1', ['D0001']);

      const summary = {
        verified_at: new Date().toISOString(),
        transport: 'postgres',
        restaurants_total: rCount.rows[0].cnt,
        dishes_total: dCount.rows[0].cnt,
        orphan_dishes: orphans.rows[0].cnt,
        cities: byCity.rows,
        closed_restaurants: closed.rows,
        r001_check: r001.rows[0] ?? null,
        d0001_check: d0001.rows[0] ?? null,
      };
      console.log(JSON.stringify(summary, null, 2));
      if (summary.orphan_dishes > 0 || !summary.r001_check || !summary.d0001_check) process.exit(1);
    } finally {
      await pool.end();
    }
    return;
  }

  if (!(supabaseUrl && supabaseSecret)) {
    console.error('ERROR: Set DATABASE_URL or both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(1);
  }

  const sb = createClient(supabaseUrl, supabaseSecret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const [{ count: rCount }, { count: dCount }, r001Res, d0001Res, closedRes] = await Promise.all([
    sb.from('restaurants').select('id', { count: 'exact', head: true }),
    sb.from('dishes').select('id', { count: 'exact', head: true }),
    sb.from('restaurants').select('id, name, city, is_open').eq('id', 'R001').maybeSingle(),
    sb.from('dishes').select('id, restaurant_id, name, price_paise, veg_type').eq('id', 'D0001').maybeSingle(),
    sb.from('restaurants').select('id, name, city').eq('is_open', false).order('id'),
  ]);

  const summary = {
    verified_at: new Date().toISOString(),
    transport: 'supabase-rest',
    restaurants_total: rCount ?? 0,
    dishes_total: dCount ?? 0,
    closed_restaurants_count: closedRes.data?.length ?? 0,
    r001_check: r001Res.data ?? null,
    d0001_check: d0001Res.data ?? null,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.r001_check || !summary.d0001_check || summary.restaurants_total !== 120 || summary.dishes_total !== 3000) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
