// A private Vite dev server for one harness run.
//
// Hot reload and file watching are OFF: other agents edit files while we test,
// and a reload in the middle of a run would look like a crash.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createServer, createLogger } from 'vite';
import { ROOT } from './cli.mjs';

// 5212 is the harness port in docs/SWARM.md; the others let several agents run checks at once.
const PORTS = [5212, ...Array.from({ length: 20 }, (_, i) => 5220 + i)];

const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

/** `pages`: paths relative to the root, used to pre-bundle exactly what they import. */
export async function startServer(pages) {
  const errors = [];
  const logger = createLogger('error', { allowClearScreen: false });
  logger.error = (msg) => errors.push(String(msg).replace(/\x1b\[[0-9;]*m/g, '').trim());
  let lastError = new Error('no free port in the harness range');
  for (const port of PORTS) {
    if (!(await portFree(port))) continue;
    // vite.config.ts reads these when it is loaded.
    process.env.NP_PORT = String(port);
    process.env.NP_CACHE = `node_modules/.vite-harness-${port}`;
    try {
      const server = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, 'vite.config.ts'),
        cacheDir: `node_modules/.vite-harness-${port}`,
        customLogger: logger,
        clearScreen: false,
        server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null, forwardConsole: false },
        optimizeDeps: {
          entries: pages.filter((p) => fs.existsSync(path.join(ROOT, p))),
          include: ['three', 'three/webgpu', 'three/tsl'],
        },
      });
      await server.listen();
      return { base: `http://127.0.0.1:${port}`, errors, close: () => server.close() };
    } catch (e) {
      lastError = e;
      if (!/port|EADDRINUSE/i.test(String(e?.message))) throw e;
    }
  }
  throw lastError;
}
