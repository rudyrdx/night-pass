import { lookup } from 'node:dns/promises';
import { realpathSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { defineConfig, mergeConfig } from 'vite';
import base from '../../vite.config.ts';
import { createCoordinator } from './coordinator.ts';

// Only preview can bind to the LAN. Resolve once and bind to that exact address.
export async function lanPreview(
  env: NodeJS.ProcessEnv,
  resolveHost = async (name: string) => (await lookup(name, { family: 4 })).address,
  canonical = (path: string) => realpathSync(path),
) {
  const { NP_LOBBY_HOST: host, NP_LOBBY_CERT: cert, NP_LOBBY_KEY: key } = env;
  if (host === undefined && cert === undefined && key === undefined) return;
  if (!host?.trim() || !cert?.trim() || !key?.trim()) {
    throw new Error('Set NP_LOBBY_HOST, NP_LOBBY_CERT and NP_LOBBY_KEY together for LAN preview.');
  }
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error('Use one LAN IPv4 address or DNS name.');
  const address = isIPv4(host) ? host : await resolveHost(host);
  if (!isIPv4(address) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) {
    throw new Error('NP_LOBBY_HOST must resolve to a private LAN IPv4 address.');
  }

  // Vite accepts TLS file paths. Keep both outside the source tree and its static assets.
  const root = canonical(process.cwd());
  function outsideProject(path: string) {
    const file = canonical(path);
    const rel = relative(root, file);
    if (!isAbsolute(rel) && !rel.startsWith('..' + sep)) {
      throw new Error('Keep the lobby certificate and private key outside the project.');
    }
    return file;
  }
  return { host: address, https: { cert: outsideProject(cert), key: outsideProject(key) }, cors: false };
}

// Explicit local playtest only. Normal dev/preview and the static deployment have no room service.
export default defineConfig(async ({ isPreview }) => {
  const lan = isPreview ? await lanPreview(process.env) : undefined;
  return mergeConfig(base, defineConfig({
    ...(lan && { preview: lan }),
    // Reject a stale tab from a previous lobby build or dev-server session.
    define: { 'import.meta.env.VITE_LOBBY_BUILD': JSON.stringify(Date.now().toString(36)) },
    plugins: [{
      name: 'night-pass-lobby',
      configureServer(server) {
        if (server.config.server.host !== '127.0.0.1') throw new Error('Use lobby:preview with HTTPS for LAN play.');
        server.middlewares.use(createCoordinator());
      },
      configurePreviewServer(server) {
        const { host, port } = server.config.preview;
        if (host !== (lan?.host ?? '127.0.0.1')) throw new Error('Use NP_LOBBY_HOST instead of --host.');
        if (lan) {
          const output = resolve(server.config.root, server.config.environments.client.build.outDir);
          if (relative(realpathSync(process.cwd()), realpathSync(output)) !== 'dist-lobby') {
            throw new Error('Only the dist-lobby build can be served on the LAN.');
          }
          const expected = process.env.NP_LOBBY_HOST!.toLowerCase() + (port === 443 ? '' : ':' + port);
          server.middlewares.use((req, res, next) => {
            // HTTP/2 browsers use :authority instead of Host. Keep the same origin check for both.
            const authority = req.headers[':authority'] ?? req.headers.host;
            if (authority !== expected) {
              res.writeHead(403).end();
              return;
            }
            req.headers.host = authority;
            next();
          });
        }
        server.middlewares.use(createCoordinator());
      },
    }],
  }));
});
