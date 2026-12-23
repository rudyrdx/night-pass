// A static file server that can answer for part of a file, which a video needs, and take what a page sends.
//   node tools/demo-video/serve.mjs <root> <port> [/address/=folder ...]
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { isMain } from '../harness/lib/cli.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.bin': 'application/octet-stream',
};

/**
 * `mounts`: other folders by address, longest first. `onPost(address, bytes)` may return a promise. `likeReleases`: films
 * come the way GitHub serves the files of a release, by a redirect to an address without a name, as plain data to be saved.
 * Such an address is good for a while only; `expire()` on the result ends that for all addresses given out so far.
 */
export async function serve(root, port, { mounts = {}, onPost, likeReleases = false } = {}) {
  const log = [];
  /** Addresses of films given out, and how many of them are no longer good. */
  let given = 0;
  let dead = 0;
  const running = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'POST') {
        if (!onPost) return void res.writeHead(405).end();
        const parts = [];
        for await (const part of req) parts.push(part);
        await onPost(url, Buffer.concat(parts));
        return void res.writeHead(204).end();
      }
      let path = decodeURIComponent(url.pathname);
      if (likeReleases && path.endsWith('.mp4')) return void res.writeHead(302, { location: `/asset/${Buffer.from(path).toString('hex')}?se=${++given}` }).end();
      const asset = path.startsWith('/asset/');
      if (asset && Number(url.searchParams.get('se')) <= dead) return void res.writeHead(403, { 'content-type': 'application/xml' }).end('<Error/>');
      if (asset) path = Buffer.from(path.slice(7), 'hex').toString();
      if (path.endsWith('/')) path += 'index.html';
      const mount = Object.keys(mounts).find((m) => path.startsWith(m));
      const base = resolve(mount ? mounts[mount] : root);
      const file = normalize(join(base, mount ? path.slice(mount.length) : path));
      if (!file.startsWith(base)) return void res.writeHead(403).end();
      const { size } = statSync(file);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const from = range ? Number(range[1]) : 0;
      const to = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      const head = {
        'content-type': (!asset && TYPES[extname(file).toLowerCase()]) || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store',
        ...(asset ? { 'content-disposition': 'attachment; filename=film.mp4' } : {}),
      };
      if (range && from >= size) return void res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      res.writeHead(range ? 206 : 200, { ...head, 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
      if (size === 0) return void res.end();
      if (asset) running.add(res);
      res.on('close', () => running.delete(res));
      createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
    } catch (e) {
      log.push(`${req.method} ${req.url}: ${e.message}`);
      if (!res.headersSent) res.writeHead(req.method === 'POST' ? 500 : 404, { 'content-type': 'text/plain' });
      res.end(req.method === 'POST' ? String(e.message) : 'not found');
    }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  const expire = () => {
    dead = given;
    for (const res of running) res.destroy();
  };
  return { expire, given: () => given, address: `http://127.0.0.1:${port}/`, log, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) };
}

if (isMain(import.meta.url)) {
  const [root, port, ...more] = process.argv.slice(2);
  const { address } = await serve(root, Number(port), { mounts: Object.fromEntries(more.map((m) => m.split('='))) });
  console.log(`serving ${root} at ${address}`);
}
