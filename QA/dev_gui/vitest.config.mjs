import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { firefox } from 'playwright';

// Tests of dev_gui/src/modules. The modules and their dependencies stay in dev_gui
// (dev_gui/node_modules must be installed); only the test tooling is installed here.
const here = path.dirname(fileURLToPath(import.meta.url));
const devgui = path.resolve(here, '../../dev_gui');
// app packages imported by the tests themselves resolve from dev_gui, like the modules do
const fromDevGui = createRequire(path.join(devgui, 'package.json'));
// production build output (npm run build in dev_gui): its CSS can be loaded by browser tests
const dist = path.resolve(here, '../../appli/static/gui/dist');
// Playwright's own Firefox build, if downloaded on this machine
const hasFirefox = fs.existsSync(firefox.executablePath());

// two test groups:
// - unit: fast, simulated DOM (happy-dom) - pure logic and DOM building
// - browser: real headless Chromium, and Firefox when available - browser storage (OPFS), Workers, File, zip.js
export default defineConfig({
  resolve: {
    alias: {
      '@modules': path.join(devgui, 'src/modules'),
      '@dist': dist,
      '@zip.js/zip.js': fromDevGui.resolve('@zip.js/zip.js'),
    },
  },
  server: {
    fs: {
      allow: [here, devgui, dist],
    },
  },
  plugins: [{
    // CSS is not under test. Modules import CSS the webpack way (`import x from '….css'`,
    // default export from style-loader, tailwind @apply on classes defined elsewhere):
    // replace every CSS file by an empty module (except `?raw` imports: built CSS read by tests)
    name: 'css-stub',
    enforce: 'pre',
    resolveId(source) {
      const [file, query = ''] = source.split('?');
      // glob patterns (import.meta.glob('….css')) are resolved through plugins too: leave them
      if (file.endsWith('.css') && !file.includes('*') && !/(^|&)raw(&|$)/.test(query)) return '\0css-stub';
    },
    load(id) {
      if (id === '\0css-stub') return 'export default "";';
    },
  }, {
    // a minimal tus server and unpack status, as the back answers them: uploads from the
    // browser tests go through the real tus-js-client. GET /__test/tus lists what was received.
    name: 'fake-tus',
    configureServer(server) {
      const uploads = {};
      let next = 0;
      server.middlewares.use((req, res, nextmw) => {
        const url = req.url.split('?')[0];
        const tus = { 'Tus-Resumable': '1.0.0', 'Cache-Control': 'no-store' };
        if (url === '/__test/tus') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(Object.values(uploads)));
        }
        if (url === '/api/user_files/upload' && req.method === 'POST') {
          const id = `u${++next}`;
          const meta = Object.fromEntries((req.headers['upload-metadata'] || '').split(',')
            .filter(Boolean).map((kv) => {
              const [k, v = ''] = kv.trim().split(' ');
              return [k, Buffer.from(v, 'base64').toString()];
            }));
          uploads[id] = { id, meta, length: Number(req.headers['upload-length']), offset: 0 };
          res.writeHead(201, { ...tus, Location: `/api/user_files/upload/${id}` });
          return res.end();
        }
        const m = url.match(/^\/api\/user_files\/upload\/(u\d+)$/);
        if (m && uploads[m[1]]) {
          const up = uploads[m[1]];
          if (req.method === 'HEAD') {
            res.writeHead(200, { ...tus, 'Upload-Offset': up.offset, 'Upload-Length': up.length });
            return res.end();
          }
          if (req.method === 'PATCH') {
            req.on('data', (chunk) => { up.offset += chunk.length; });
            req.on('end', () => {
              res.writeHead(204, { ...tus, 'Upload-Offset': up.offset });
              res.end();
            });
            return;
          }
        }
        if (url.startsWith('/api/user_files/unpack_status/')) {
          // unpacked at once: no status left
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end('{"detail":"Not Found"}');
        }
        nextmw();
      });
    },
  }, {
    // botdetect-clean.min.js is a UMD bundle: webpack reads it as CommonJS (default export =
    // module.exports); served as a native ES module it only sets the global self.BotDetect
    name: 'botdetect-shim',
    transform(code, id) {
      if (id.split('?')[0].endsWith('/botdetect-clean.min.js')) {
        return code + '\nexport default self.BotDetect;\n';
      }
    },
  }],
  test: {
    projects: [{
        extends: true,
        test: {
          name: 'unit',
          environment: 'happy-dom',
          include: ['unit/**/*.test.js'],
          setupFiles: ['setup.js'],
        },
      },
      {
        extends: true,
        test: {
          name: 'browser',
          include: ['browser/**/*.test.js'],
          setupFiles: ['setup.js'],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            // Firefox has no showDirectoryPicker: folders come from <input webkitdirectory> (ecotaxa/ecotaxa#19).
            // It runs only where Playwright's Firefox is already there (not installed by CI).
            instances: [{
              browser: 'chromium'
            }, ...(hasFirefox ? [{
              browser: 'firefox'
            }] : [])],
          },
        },
      },
    ],
  },
});
