import { createVeilServer } from './app.js';

const server = await createVeilServer();
const port = await server.listen();
console.log(`Veil listening on port ${port} (${process.env.NODE_ENV === 'production' ? 'production' : 'development'})`);

async function shutdown(): Promise<void> {
  try {
    await server.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => {
  void shutdown();
});
process.on('SIGINT', () => {
  void shutdown();
});
