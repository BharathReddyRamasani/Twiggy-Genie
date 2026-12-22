import { buildServer } from './app.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const built = await buildServer(config);

  const address = await built.app.listen({
    port: config.env.PORT,
    host: config.env.HOST,
  });

  built.app.log.info(
    { address, mcp: `${address}/mcp`, authMode: 'supabase', dbMode: config.dbMode },
    'Twiggy Genie server listening'
  );

  const shutdown = async () => {
    await built.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
