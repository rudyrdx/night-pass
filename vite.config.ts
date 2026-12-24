import { defineConfig } from 'vitest/config';
import { lobbyAddress } from './tools/lobby/address.ts';

// Each agent runs its own dev server: set NP_PORT (and NP_CACHE to a private
// folder under node_modules) so parallel servers do not collide.
const port = Number(process.env.NP_PORT ?? 5173);

// The folder of the web address the game is served from: '/' by default, '/night-pass/' on GitHub
// Pages (NP_BASE=night-pass). Slashes at the ends are optional: Git Bash on Windows turns a value
// that starts with one into a file path. Code must build addresses from import.meta.env.BASE_URL.
const folder = (process.env.NP_BASE ?? '').replace(/^\/+|\/+$/g, '');
const base = folder ? `/${folder}/` : '/';

// The address of the service that introduces two drivers to each other (docs/player-hosted-lobbies.md). Without it the
// game is built without the lobby. Two drivers need the same build: its commit tells them apart, or else the moment.
const lobby = lobbyAddress(process.env.VITE_LOBBY_URL);
const revision = process.env.GITHUB_SHA?.slice(0, 12) || Date.now().toString(36);

export default defineConfig({
  base,
  define: {
    'import.meta.env.VITE_LOBBY_URL': JSON.stringify(lobby),
    ...(lobby && { 'import.meta.env.VITE_LOBBY_BUILD': JSON.stringify(revision) }),
  },
  // 'three' and 'three/webgpu' are two separate builds of the library. A module
  // that imports the plain one would get its own copy of every class, and
  // instanceof checks and materials would silently fail against the renderer.
  // Send the bare import to the WebGPU build so there is exactly one copy.
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  cacheDir: process.env.NP_CACHE ?? 'node_modules/.vite',
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    // Several dev servers run at once on this machine. Without this each one
    // watches tens of thousands of files it never serves (the Python
    // environment, raw downloads, private build folders, captures), which
    // cost about a tenth of the whole CPU per server.
    watch: {
      ignored: [
        '**/tools/.venv/**',
        '**/assets-raw/**',
        '**/dist/**',
        '**/dist-*/**',
        '**/.playwright-mcp/**',
        '**/__pycache__/**',
        '**/*.wav',
        '**/*.ogg',
        '**/*.mp3',
        '**/*.png',
        '**/*.jpg',
      ],
    },
  },
  preview: { host: '127.0.0.1', port: port + 1000, strictPort: true },
  build: { target: 'es2022', sourcemap: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts', 'tools/lobby/**/*.test.ts', 'tools/performance/**/*.test.mjs'],
  },
});
