// SPDX-License-Identifier: GPL-3.0-or-later
// Serve only the packaged scene and its traffic and district inputs. The
// ordinary game dev server deliberately restricts generated files to JSON.
import {createReadStream, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const [, , directory, port = '5173'] = process.argv;
if (!directory) throw Error('Usage: node scripts/serve-traffic-lab.mjs <tile directory> [port]');
const tiles = resolve(directory);
const manifest = JSON.parse(readFileSync(join(tiles, 'scene.json'), 'utf8'));
if (!manifest.farTraffic) throw Error('The scene has no distant traffic table.');
const {lines, table} = manifest.farTraffic;
const files = new Set(['scene.json', lines.file, table.file, table.gzip?.file]);
for (const [key, parent] of Object.entries(manifest.hlod?.parents ?? {})) {
  if (key.startsWith('L2:')) files.add(parent.file);
}
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)), configFile: false, publicDir: false,
  server: {host: '127.0.0.1', port: Number(port), strictPort: true, hmr: false},
  optimizeDeps: {include: ['three', 'three/webgpu', 'three/tsl', 'three/addons/controls/OrbitControls.js'],
    exclude: ['three-mesh-bvh']},
  plugins: [{
    name: 'traffic-lab-data',
    configureServer(server) {
      server.middlewares.use('/generated/city-tiles/', (request, response) => {
        const name = request.url.slice(1);
        if (!files.has(name) || !/^(?:scene\.json|[\w-]+\.bin)$/.test(name)) {
          response.writeHead(404).end();
          return;
        }
        response.setHeader('Content-Type', name === 'scene.json' ? 'application/json' : 'application/octet-stream');
        const stream = createReadStream(join(tiles, name));
        stream.on('error', () => response.destroy());
        stream.pipe(response);
      });
    },
  }],
});
await server.listen();
console.log('Open http://127.0.0.1:' + port + '/traffic-lab.html');
