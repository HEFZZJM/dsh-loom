#!/usr/bin/env node
/**
 * DSH Loom (提花织机) — Zero-Dependency Headless Browser Visual, Spatial & Interactive Probe
 *
 * Uses Node.js native HTTP + WebSocket (Chrome DevTools Protocol) to render workspace HTML
 * inside a real headless Chromium/Chrome/Edge instance over a local HTTP server (avoiding file:// CORS),
 * and extracts objective visual/geometric/contrast/canvas/interaction telemetry:
 *  1. Uncaught JS exceptions (`pageerror`), `console.error`, and local 404 asset failures
 *  2. Desktop (1440x900) & Mobile (390x844) viewport overflow, protagonist first-fold visibility
 *  3. Sibling bounding-box collisions, text clipping (`overflow: hidden` truncation), zero-size controls
 *  4. `<canvas>` real pixel entropy / non-blank check & `<svg>` rendered geometry vitality
 *  5. WCAG computed luminance contrast failures & Anti-Slop palette/typography diagnostics
 *  6. Autonomous interactive monkey-testing (clicks buttons/tabs/chips, adjusts range sliders, checks live state mutation)
 *  7. Optional PNG screenshot capture (`--screenshot-dir=...`)
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)=(.*)$/);
    return m ? [m[1], m[2]] : [a.replace(/^--/, ''), 'true'];
  })
);

const WORKSPACE = path.resolve(args.workspace || process.env.LOOM_WORKSPACE || process.cwd());
const MODE = args.mode || 'full'; // 'fast' | 'full'
const LIVE_URL = args.url || '';
const DEFAULT_SHOTS_BASE =
  process.env.LOOM_TMP_DIR?.trim() ||
  (process.env.LOOM_DATA_DIR?.trim()
    ? path.join(path.resolve(process.env.LOOM_DATA_DIR.trim()), 'tmp')
    : os.tmpdir());
const SCREENSHOT_DIR =
  args['screenshot-dir'] ||
  process.env.LOOM_VISUAL_OUT_DIR ||
  (args['no-screenshots'] === 'true'
    ? ''
    : path.join(DEFAULT_SHOTS_BASE, `loom-visual-shots-${process.pid}-${Date.now()}`));
const ENTRY_ARG = args.entry || '';
const FORCE_DISABLE_GPU =
  args['disable-gpu'] === 'true' || process.env.LOOM_DISABLE_GPU === '1';
const USE_HARDWARE_GPU =
  !FORCE_DISABLE_GPU &&
  (process.platform === 'darwin' ||
    process.platform === 'win32' ||
    process.env.LOOM_ENABLE_GPU === '1');
const USE_CPU_RAF_THROTTLE =
  args['cpu-throttle'] === 'true' || (!USE_HARDWARE_GPU && args['cpu-throttle'] !== 'false');

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'lib',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  '.loom_visual',
]);

function findHtmlFiles(dir, depth = 0, acc = []) {
  if (depth > 3 || !fs.existsSync(dir)) return acc;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('._') || e.name === '.DS_Store') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        findHtmlFiles(full, depth + 1, acc);
      } else if (/\.html?$/i.test(e.name) && !/(^|_)(test|spec|fixture)/i.test(e.name)) {
        const st = fs.statSync(full);
        acc.push({
          full,
          rel: path.relative(WORKSPACE, full).split(path.sep).join('/'),
          mtime: st.mtimeMs,
          size: st.size,
        });
      }
    }
  } catch {
    // ignore permission errors
  }
  return acc;
}

function findBrowserBinary() {
  if (process.env.LOOM_CHROME_BIN && fs.existsSync(process.env.LOOM_CHROME_BIN)) {
    return process.env.LOOM_CHROME_BIN;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/data/root-cache/ms-playwright/chromium-1228/chrome-linux64/chrome',
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium',
          ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        let relPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
        if (!relPath || relPath.endsWith('/')) relPath += 'index.html';
        const safePath = path.resolve(rootDir, relPath);
        if (!safePath.startsWith(path.resolve(rootDir))) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
          if (u.pathname === '/favicon.ico') {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(safePath).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Internal Error');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
    server.on('error', reject);
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function killProcessTree(proc) {
  if (!proc) return;
  if (process.platform === 'win32' && proc.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 2500,
      });
    } catch {}
  } else if (proc.pid) {
    try {
      process.kill(-proc.pid, 'SIGKILL');
    } catch {}
  }
  try {
    proc.kill('SIGKILL');
  } catch {}
}

function resolveNodeModuleEntry(rootDir, relEntry) {
  const searchBases = [
    path.join(rootDir, 'node_modules'),
    path.join(path.dirname(rootDir), 'node_modules'),
    ...(process.env.NODE_PATH || '')
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean),
  ];
  for (const base of searchBases) {
    const candidate = path.join(base, relEntry);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function detectFrameworkWorkspace(workspaceDir) {
  const checkDirs = [workspaceDir];
  for (const sub of ['client', 'frontend', 'web', 'app']) {
    const fullSub = path.join(workspaceDir, sub);
    if (fs.existsSync(path.join(fullSub, 'package.json'))) {
      checkDirs.push(fullSub);
    }
  }
  for (const dir of checkDirs) {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    if (!pkg || pkg.name === 'dsh-loom') continue;
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const scripts = pkg.scripts || {};
    const devScript = String(scripts.dev || scripts.start || '').trim();
    const indexHtmlPath = path.join(dir, 'index.html');
    const indexHtmlTxt = fs.existsSync(indexHtmlPath)
      ? fs.readFileSync(indexHtmlPath, 'utf8')
      : '';
    const htmlImportsUnbundledModule =
      /<script[^>]+src=["'][^"']*\.(?:tsx|jsx|ts|vue|svelte)(?:\?[^"']*)?["']/i.test(
        indexHtmlTxt
      ) ||
      (/<div\s+id=["'](?:root|app|__next)["']\s*>\s*<\/div>/i.test(indexHtmlTxt) &&
        Boolean(devScript));

    let frameworkKind = '';
    if (deps.vite || /\bvite\b/.test(devScript)) {
      frameworkKind = 'vite';
    } else if (deps.next || /\bnext(?:\s+dev)?\b/.test(devScript)) {
      frameworkKind = 'next';
    } else if (deps.astro || /\bastro(?:\s+dev)?\b/.test(devScript)) {
      frameworkKind = 'astro';
    } else if (
      deps['react-scripts'] ||
      deps['@vue/cli-service'] ||
      deps.nuxt ||
      deps['@sveltejs/kit'] ||
      htmlImportsUnbundledModule
    ) {
      frameworkKind = 'custom-dev';
    }

    if (frameworkKind) {
      return {
        dir,
        relDir: path.relative(workspaceDir, dir).split(path.sep).join('/') || '.',
        frameworkKind,
        devScript,
        pkg,
      };
    }
  }
  return null;
}

async function startFrameworkDevServer(fwSpec) {
  const port = await getFreePort();
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    BROWSER: 'none',
    CI: 'true',
    FORCE_COLOR: '0',
  };

  // Fallback to prebuilt dist/ or build/ if node_modules are absent and no custom node script can run standalone
  const viteBin = resolveNodeModuleEntry(fwSpec.dir, 'vite/bin/vite.js');
  const nextBin = resolveNodeModuleEntry(fwSpec.dir, 'next/dist/bin/next');
  const astroBin = resolveNodeModuleEntry(fwSpec.dir, 'astro/astro.js');
  const hasNodeModules =
    Boolean(viteBin || nextBin || astroBin) ||
    fs.existsSync(path.join(fwSpec.dir, 'node_modules')) ||
    /^node\s+/i.test(fwSpec.devScript);

  if (!hasNodeModules) {
    for (const distName of ['dist', 'build', 'out']) {
      const distDir = path.join(fwSpec.dir, distName);
      if (fs.existsSync(path.join(distDir, 'index.html'))) {
        const staticHandle = await startStaticServer(distDir);
        return {
          mode: `${fwSpec.frameworkKind}-static-${distName}`,
          url: `http://127.0.0.1:${staticHandle.port}/index.html`,
          port: staticHandle.port,
          server: staticHandle.server,
          proc: null,
        };
      }
    }
  }

  let cmd = process.execPath;
  if (process.platform === 'darwin' && process.execPath.includes('DeepSeek Harness.app')) {
    for (const sysNode of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
      if (fs.existsSync(sysNode)) {
        cmd = sysNode;
        break;
      }
    }
  }
  let cmdArgs = [];
  let useShell = false;

  if (fwSpec.frameworkKind === 'vite' && viteBin) {
    cmdArgs = [
      viteBin,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
      '--clearScreen',
      'false',
    ];
  } else if (fwSpec.frameworkKind === 'next' && nextBin) {
    cmdArgs = [nextBin, 'dev', '-H', '127.0.0.1', '-p', String(port)];
  } else if (fwSpec.frameworkKind === 'astro' && astroBin) {
    cmdArgs = [astroBin, 'dev', '--host', '127.0.0.1', '--port', String(port)];
  } else if (/^node\s+([^\s]+)(.*)$/i.test(fwSpec.devScript)) {
    const m = fwSpec.devScript.match(/^node\s+([^\s]+)(.*)$/i);
    const scriptFile = m[1].replace(/^['"]|['"]$/g, '');
    const restArgs = (m[2] || '').trim().split(/\s+/).filter(Boolean);
    cmdArgs = [scriptFile, ...restArgs, `--port=${port}`];
  } else {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const hasNpm =
      spawnSync(npmBin, ['--version'], { shell: process.platform === 'win32', stdio: 'ignore' })
        .status === 0;
    cmd = hasNpm ? npmBin : process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    cmdArgs = ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port)];
    useShell = process.platform === 'win32';
  }

  const proc = spawn(cmd, cmdArgs, {
    cwd: fwSpec.dir,
    env,
    shell: useShell,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let logBuf = '';
  let detectedPort = port;
  const onOut = (chunk) => {
    logBuf += chunk.toString('utf8');
    const urlMatch = logBuf.match(/https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/i);
    if (urlMatch) {
      detectedPort = Number(urlMatch[1]) || detectedPort;
    }
  };
  proc.stdout?.on('data', onOut);
  proc.stderr?.on('data', onOut);

  let procExited = false;
  proc.on('exit', () => {
    procExited = true;
  });

  const deadline = Date.now() + 14000;
  let readyUrl = '';
  while (Date.now() < deadline && !procExited) {
    const candidateUrl = `http://127.0.0.1:${detectedPort}/`;
    try {
      const res = await fetch(candidateUrl, { signal: AbortSignal.timeout(900) });
      if (res.status < 500) {
        readyUrl = candidateUrl;
        break;
      }
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 140));
  }

  if (!readyUrl) {
    killProcessTree(proc);
    throw new Error(
      `Framework dev server (${fwSpec.frameworkKind}) failed to become ready within 14s: ${logBuf.slice(-320)}`
    );
  }

  return {
    mode: `${fwSpec.frameworkKind}-devserver`,
    url: readyUrl,
    port: detectedPort,
    server: null,
    proc,
  };
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 4000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${e?.message || 'unknown'}`));
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej, t } = this.pending.get(msg.id);
            clearTimeout(t);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
          } else if (msg.method) {
            const list = this.listeners.get(msg.method) || [];
            for (const fn of list) fn(msg.params || {});
          }
        } catch {
          // ignore malformed CDP packet
        }
      });
    });
  }

  on(method, fn) {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send(method, params = {}, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    for (const { t } of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {}
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
  return res.json();
}

async function launchHeadlessChrome(binPath, userDataDir) {
  const gpuArgs = USE_HARDWARE_GPU
    ? process.platform === 'darwin'
      ? [
          '--use-gl=angle',
          '--use-angle=metal',
          '--enable-gpu-rasterization',
          '--ignore-gpu-blocklist',
        ]
      : ['--enable-gpu-rasterization', '--ignore-gpu-blocklist']
    : ['--disable-gpu'];

  const chromeArgs = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-sandbox',
    '--disable-setuid-sandbox',
    ...gpuArgs,
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--hide-scrollbars',
    '--window-size=1440,900',
    'about:blank',
  ];

  const proc = spawn(binPath, chromeArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for DevTools listening URL')), 6000);
    const onChunk = (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1].trim());
      }
    };
    proc.stderr.on('data', onChunk);
    proc.stdout.on('data', onChunk);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early with code ${code}: ${buf.slice(-300)}`));
    });
  });

  const portMatch = wsBrowserUrl.match(/127\.0\.0\.1:(\d+)/);
  const debugPort = Number(portMatch[1]);
  const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('No inspectable page target found in headless browser');
  }
  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl };
}

const IN_PAGE_AUDIT_SCRIPT = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docEl = document.documentElement;
  const body = document.body;
  const scrollW = Math.max(docEl.scrollWidth, body ? body.scrollWidth : 0);
  const scrollH = Math.max(docEl.scrollHeight, body ? body.scrollHeight : 0);
  const horizontalOverflowPx = Math.max(0, Math.round(scrollW - vw));

  function parseRgba(str) {
    if (!str || str === 'transparent') return [0, 0, 0, 0];
    const m = str.match(/rgba?\\(\\s*([0-9.]+)[,\\s]+([0-9.]+)[,\\s]+([0-9.]+)(?:[,/\\s]+([0-9.]+))?\\s*\\)/i);
    if (!m) return [0, 0, 0, 0];
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  }

  function blend(fg, bg) {
    const a = fg[3] + bg[3] * (1 - fg[3]);
    if (a <= 0.001) return [255, 255, 255, 1];
    return [
      (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
      (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
      (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
      a,
    ];
  }

  function relLum(rgb) {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }

  function contrastRatio(rgb1, rgb2) {
    const l1 = relLum(rgb1);
    const l2 = relLum(rgb2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function describeEl(el) {
    if (!el || !el.tagName) return 'node';
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
      : '';
    return tag + id + cls;
  }

  function resolveEffectiveBg(el) {
    const chain = [];
    let cur = el;
    let hasGradientBg = false;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        hasGradientBg = true;
      }
      const rgba = parseRgba(cs.backgroundColor);
      if (rgba[3] > 0.01) chain.unshift(rgba);
      if (rgba[3] >= 0.99) break;
      cur = cur.parentElement;
    }
    let acc = [255, 255, 255, 1];
    for (const c of chain) acc = blend(c, acc);
    return { rgb: acc, hasGradientBg };
  }

  function isVisible(el, cs, r) {
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false;
    if (r.width <= 1 || r.height <= 1) return false;
    let cur = el;
    for (let d = 0; d < 5 && cur && cur.nodeType === 1; d++) {
      const c = d === 0 ? cs : getComputedStyle(cur);
      if (c.backfaceVisibility === 'hidden' && c.transform && c.transform.startsWith('matrix3d(')) {
        const nums = c.transform.slice(9, -1).split(',').map((x) => Number(x.trim()));
        // m11 < -0.2 or m33 < -0.2 indicates rotated >100deg away from viewer (flipped card back face)
        if (nums[0] < -0.2 || nums[10] < -0.2) return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  const allEls = Array.from(document.querySelectorAll('*'));
  const clippedElements = [];
  const lowContrastItems = [];
  const fontFamilies = new Set();
  const bgColors = new Map();
  const slopSignals = [];
  let maxFontSize = 0;
  let bodyFontSize = parseFloat(getComputedStyle(body || docEl).fontSize) || 16;

  // Check AI-slop clichés in computed backgrounds & gradients
  for (const el of allEls.slice(0, 600)) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!isVisible(el, cs, r)) continue;

    if (cs.fontFamily) {
      fontFamilies.add(cs.fontFamily.split(',')[0].replace(/['"]/g, '').trim());
    }
    const fsPx = parseFloat(cs.fontSize) || 0;
    if (fsPx > maxFontSize && (el.textContent || '').trim().length > 0) maxFontSize = fsPx;

    const bgStr = cs.backgroundColor;
    if (bgStr && bgStr !== 'rgba(0, 0, 0, 0)') {
      bgColors.set(bgStr, (bgColors.get(bgStr) || 0) + Math.round(r.width * r.height));
    }
    const bgImg = cs.backgroundImage || '';
    if (/rgb\\(\\s*(?:99,\\s*102,\\s*241|139,\\s*92,\\s*246|168,\\s*85,\\s*247|124,\\s*58,\\s*237)/i.test(bgImg + ' ' + bgStr)) {
      if (slopSignals.length < 3) slopSignals.push('检测到典型 AI 模板蓝紫霓虹渐变色值 (' + describeEl(el) + ')');
    }

    // Text clipping check on leaf/near-leaf text containers
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(' ');
    if (directText.length > 0) {
      const fgRgba = parseRgba(cs.color);
      const { rgb: bgRgb, hasGradientBg } = resolveEffectiveBg(el);
      if (!hasGradientBg && fgRgba[3] > 0.35) {
        const cr = contrastRatio(fgRgba, bgRgb);
        const minCr = fsPx >= 22 ? 2.6 : 3.4;
        if (cr < minCr && lowContrastItems.length < 6) {
          lowContrastItems.push(
            describeEl(el) + ' 对比度过低 (' + cr.toFixed(2) + ':1, 文字=\"' + directText.slice(0, 22) + '\")'
          );
        }
      }
      if (
        el !== body &&
        el !== docEl &&
        cs.overflowY === 'hidden' &&
        cs.textOverflow !== 'ellipsis' &&
        (!cs.webkitLineClamp || cs.webkitLineClamp === 'none') &&
        r.height > 14 &&
        el.clientHeight > 0 &&
        el.scrollHeight > el.clientHeight + Math.max(12, fsPx * 0.75)
      ) {
        if (clippedElements.length < 5) {
          clippedElements.push(
            describeEl(el) + ' 文字纵向被 overflow-y:hidden 截断 (scrollH=' + el.scrollHeight + ' > clientH=' + el.clientHeight + ')'
          );
        }
      }
    }
  }

  // Sibling + absolute-badge overlap check (includes >=10x10px narrow/vertical-rl text badges, excluding full-bleed canvas/svg backdrops)
  const overlaps = [];
  const overlapSeen = new Set();
  const pushOverlap = (elA, elB, ratio) => {
    if (overlaps.length >= 6) return;
    const dA = describeEl(elA);
    const dB = describeEl(elB);
    const key = dA < dB ? dA + '||' + dB : dB + '||' + dA;
    if (overlapSeen.has(key)) return;
    overlapSeen.add(key);
    overlaps.push(
      dA + ' 与节点 ' + dB + ' 发生物理重叠 (' + Math.round(ratio * 100) + '%)'
    );
  };
  const parentCandidates = Array.from(document.querySelectorAll('header, main, section, nav, footer, article, aside, div, form')).slice(0, 180);
  for (const parent of parentCandidates) {
    const pRect = parent.getBoundingClientRect();
    const pArea = Math.max(1, pRect.width * pRect.height);
    const kids = Array.from(parent.children).filter((k) => {
      const cs = getComputedStyle(k);
      const r = k.getBoundingClientRect();
      if (!isVisible(k, cs, r)) return false;
      if (cs.position === 'fixed' || cs.position === 'sticky') return false;
      if (cs.backfaceVisibility === 'hidden') return false;
      if (Number(cs.opacity) < 0.2) return false;
      const hasText = ((k.innerText || '').trim().length > 0);
      if (!hasText && cs.pointerEvents === 'none') return false;
      if (typeof k.className === 'string' && /\\b(?:black|sharp|accidental)[-_]?key\\b|\\bkey\\.(?:black|sharp)|(?:\\bkey\\b.*\\bblack\\b)/i.test(k.className)) return false;
      if (['CANVAS', 'SVG', 'VIDEO'].includes(k.tagName) && (r.width * r.height) / pArea > 0.55) return false;
      return (r.width >= 28 && r.height >= 18) || (hasText && r.width >= 6 && r.height >= 6);
    });
    if (kids.length >= 2 && kids.length <= 28) {
      for (let i = 0; i < kids.length; i++) {
        const a = kids[i].getBoundingClientRect();
        const csA = getComputedStyle(kids[i]);
        const absA = csA.position === 'absolute';
        const fullWrapA = kids[i].children.length > 0 && (a.width * a.height) / pArea > 0.6;
        const vertA = String(csA.writingMode || '').includes('vertical') || (csA.transform && csA.transform !== 'none');
        for (let j = i + 1; j < kids.length; j++) {
          const b = kids[j].getBoundingClientRect();
          const csB = getComputedStyle(kids[j]);
          const absB = csB.position === 'absolute';
          const fullWrapB = kids[j].children.length > 0 && (b.width * b.height) / pArea > 0.6;
          // Skip comparing an absolute corner badge/button against a full-bleed layout wrapper sibling (absTextBadges checks actual leaf text collisions)
          if ((absA && fullWrapB) || (absB && fullWrapA)) continue;
          const vertB = String(csB.writingMode || '').includes('vertical') || (csB.transform && csB.transform !== 'none');
          const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          const inter = ix * iy;
          if (inter <= 0) continue;
          const minArea = Math.min(a.width * a.height, b.width * b.height);
          const threshold = (vertA || vertB || minArea < 1800) ? 0.14 : 0.26;
          if (inter / minArea > threshold) {
            pushOverlap(kids[i], kids[j], inter / minArea);
          }
        }
      }
    }
  }

  // Also check absolute-positioned text badges colliding with cousin leaf text nodes inside the same offsetParent
  const absTextBadges = Array.from(document.querySelectorAll('span, div, p, small, label, strong, em, b, a, h1, h2, h3, h4'))
    .filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.position !== 'absolute' || cs.backfaceVisibility === 'hidden') return false;
      if (Number(cs.opacity) < 0.22) return false;
      const r = el.getBoundingClientRect();
      if (!isVisible(el, cs, r) || r.width < 6 || r.height < 6) return false;
      const txt = (el.innerText || '').trim();
      if (!txt || txt.length > 80 || el.children.length > 2) return false;
      // Ignore intentional decorative quotation marks / single-glyph watermarks
      if (txt.length <= 3 && (el.getAttribute('aria-hidden') === 'true' || parseFloat(cs.fontSize) >= 36 || Number(cs.opacity) < 0.45)) return false;
      return true;
    })
    .slice(0, 60);
  for (const badge of absTextBadges) {
    const scope = badge.offsetParent || badge.parentElement;
    if (!scope || scope === document.body) continue;
    const bRect = badge.getBoundingClientRect();
    const peerTexts = Array.from(scope.querySelectorAll('span, p, small, label, strong, em, b, a, h1, h2, h3, h4, h5, button, div'))
      .filter((peer) => {
        if (peer === badge || badge.contains(peer) || peer.contains(badge)) return false;
        let directTxt = '';
        for (const n of peer.childNodes) {
          if (n.nodeType === 3) directTxt += n.nodeValue || '';
        }
        if (!directTxt.trim()) return false;
        const cs = getComputedStyle(peer);
        if (cs.backfaceVisibility === 'hidden' || Number(cs.opacity) < 0.22) return false;
        const r = peer.getBoundingClientRect();
        return isVisible(peer, cs, r) && r.width >= 6 && r.height >= 6;
      })
      .slice(0, 50);
    for (const peer of peerTexts) {
      const pRect = peer.getBoundingClientRect();
      const ix = Math.max(0, Math.min(bRect.right, pRect.right) - Math.max(bRect.left, pRect.left));
      const iy = Math.max(0, Math.min(bRect.bottom, pRect.bottom) - Math.max(bRect.top, pRect.top));
      const inter = ix * iy;
      if (ix < 3 || iy < 5) continue;
      const minArea = Math.min(bRect.width * bRect.height, pRect.width * pRect.height);
      if (inter / minArea > 0.08 || inter >= 28) {
        pushOverlap(badge, peer, Math.max(inter / minArea, Math.min(ix / Math.min(bRect.width, pRect.width), iy / Math.min(bRect.height, pRect.height))));
      }
    }
  }

  // Canvas & SVG visual vitality check
  const canvases = Array.from(document.querySelectorAll('canvas')).map((cv) => {
    const r = cv.getBoundingClientRect();
    const cs = getComputedStyle(cv);
    const isDecorativeOverlay = cs.pointerEvents === 'none' && Number(cs.opacity) < 0.25;
    let nonBlankRatio = -1;
    let uniqueSampleColors = -1;
    try {
      const ctx2d = cv.getContext('2d', { willReadFrequently: true });
      if (ctx2d && cv.width > 0 && cv.height > 0) {
        const sw = Math.min(cv.width, 80);
        const sh = Math.min(cv.height, 80);
        const stepX = Math.max(1, Math.floor(cv.width / sw));
        const stepY = Math.max(1, Math.floor(cv.height / sh));
        const colors = new Set();
        let nonZeroAlpha = 0;
        let totalSamples = 0;
        const img = ctx2d.getImageData(0, 0, cv.width, cv.height).data;
        for (let y = 0; y < cv.height; y += stepY) {
          for (let x = 0; x < cv.width; x += stepX) {
            const idx = (y * cv.width + x) * 4;
            totalSamples++;
            if (img[idx + 3] > 6) nonZeroAlpha++;
            colors.add((img[idx] >> 2) + ':' + (img[idx + 1] >> 2) + ':' + (img[idx + 2] >> 2) + ':' + (img[idx + 3] >> 4));
          }
        }
        nonBlankRatio = totalSamples > 0 ? Number((nonZeroAlpha / totalSamples).toFixed(3)) : 0;
        uniqueSampleColors = colors.size;
      } else {
        // Might be WebGL canvas — check toDataURL length
        const dataUrl = cv.toDataURL();
        uniqueSampleColors = dataUrl.length > 1200 ? 10 : 1;
        nonBlankRatio = dataUrl.length > 1200 ? 1 : 0;
      }
    } catch {}
    return {
      selector: describeEl(cv),
      cssBox: Math.round(r.width) + 'x' + Math.round(r.height) + '@(' + Math.round(r.left) + ',' + Math.round(r.top) + ')',
      inFirstFold: r.top < vh - 100 && r.bottom > 80 && r.width >= 160 && r.height >= 120,
      nonBlankRatio,
      uniqueSampleColors,
      isBlank: !isDecorativeOverlay && ((r.width < 20 || r.height < 20) || (uniqueSampleColors >= 0 && uniqueSampleColors <= 1)),
    };
  });
  for (const c of canvases) {
    if (c.isBlank && canvases.some((o) => o !== c && o.cssBox === c.cssBox && o.uniqueSampleColors >= 12)) {
      c.isBlank = false;
    }
  }

  const svgs = Array.from(document.querySelectorAll('svg'))
    .filter((s) => {
      const r = s.getBoundingClientRect();
      return r.width >= 60 && r.height >= 60;
    })
    .slice(0, 8)
    .map((s) => {
      const r = s.getBoundingClientRect();
      const primitives = s.querySelectorAll('path, circle, rect, line, polygon, polyline, ellipse, text, g').length;
      return {
        selector: describeEl(s),
        cssBox: Math.round(r.width) + 'x' + Math.round(r.height) + '@(' + Math.round(r.left) + ',' + Math.round(r.top) + ')',
        inFirstFold: r.top < vh - 80 && r.bottom > 60,
        primitives,
      };
    });

  // Check unbacked DOM text overlays sitting over busy 2D <canvas> corners/axes (double-drawn Canvas+DOM label bug)
  const canvasOverlayCollisions = [];
  const rawCanvasEls = Array.from(document.querySelectorAll('canvas')).filter((cv) => {
    const r = cv.getBoundingClientRect();
    const cs = getComputedStyle(cv);
    return isVisible(cv, cs, r) && r.width >= 100 && r.height >= 60 && !(cs.pointerEvents === 'none' && Number(cs.opacity) < 0.25);
  });
  for (const cv of rawCanvasEls.slice(0, 4)) {
    const cvRect = cv.getBoundingClientRect();
    let ctx2d = null;
    try { ctx2d = cv.getContext('2d', { willReadFrequently: true }); } catch {}
    if (!ctx2d || cv.width <= 0 || cv.height <= 0) continue;
    const scaleX = cv.width / Math.max(1, cvRect.width);
    const scaleY = cv.height / Math.max(1, cvRect.height);
    const scope = cv.parentElement || document.body;
    const overlayTexts = Array.from(scope.querySelectorAll('span, div, p, small, label, strong'))
      .filter((el) => {
        if (el.tagName === 'CANVAS' || el.contains(cv)) return false;
        let directTxt = '';
        for (const n of el.childNodes) {
          if (n.nodeType === 3) directTxt += n.nodeValue || '';
        }
        if (!directTxt.trim()) return false;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (!isVisible(el, cs, r) || r.width < 8 || r.height < 6) return false;
        // Check if element or any ancestor inside the canvas container has an opaque/pill/HUD backdrop (>= 0.40 alpha or gradient card)
        let cur = el;
        let maxBgAlpha = 0;
        let hasHudGradient = false;
        for (let hop = 0; hop < 8 && cur && cur !== scope && cur !== document.body; hop++) {
          const curCs = getComputedStyle(cur);
          const rgba = parseRgba(curCs.backgroundColor);
          if (rgba && rgba[3] > maxBgAlpha) maxBgAlpha = rgba[3];
          if (curCs.backgroundImage && curCs.backgroundImage !== 'none') hasHudGradient = true;
          cur = cur.parentElement;
        }
        if (maxBgAlpha >= 0.40 || hasHudGradient) return false;
        const ix = Math.max(0, Math.min(cvRect.right, r.right) - Math.max(cvRect.left, r.left));
        const iy = Math.max(0, Math.min(cvRect.bottom, r.bottom) - Math.max(cvRect.top, r.top));
        return (ix * iy) / Math.max(1, r.width * r.height) > 0.55;
      })
      .slice(0, 14);
    for (const ovEl of overlayTexts) {
      try {
        const r = ovEl.getBoundingClientRect();
        const px = Math.max(0, Math.floor((r.left - cvRect.left) * scaleX));
        const py = Math.max(0, Math.floor((r.top - cvRect.top) * scaleY));
        const pw = Math.min(cv.width - px, Math.max(4, Math.floor(r.width * scaleX)));
        const ph = Math.min(cv.height - py, Math.max(4, Math.floor(r.height * scaleY)));
        if (pw < 4 || ph < 4) continue;
        const patch = ctx2d.getImageData(px, py, pw, ph).data;
        const colors = new Set();
        let sampleCount = 0;
        let minL = 255;
        let maxL = 0;
        const step = Math.max(4, Math.floor((pw * ph) / 220) * 4);
        for (let k = 0; k < patch.length - 3; k += step) {
          if (patch[k + 3] < 16) continue;
          colors.add((patch[k] >> 3) + ':' + (patch[k + 1] >> 3) + ':' + (patch[k + 2] >> 3));
          const lum = 0.299 * patch[k] + 0.587 * patch[k + 1] + 0.114 * patch[k + 2];
          if (lum < minL) minL = lum;
          if (lum > maxL) maxL = lum;
          sampleCount++;
        }
        if (sampleCount >= 8) {
          // High contrast ink strokes directly underneath an unbacked DOM text overlay -> Canvas+DOM text collision!
          if (colors.size >= 5 && maxL - minL >= 55 && canvasOverlayCollisions.length < 4) {
            canvasOverlayCollisions.push(
              describeEl(ovEl) + ' 无底衬直接叠压在高频绘制的 ' + describeEl(cv) + ' 局部笔画之上 (underColors=' + colors.size + ', lumSpan=' + Math.round(maxL - minL) + ')'
            );
          }
        }
      } catch {}
    }
  }

  // Top dominant background colors
  const topBgs = [...bgColors.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c]) => c);

  // Interactive controls inventory
  const controls = Array.from(
    document.querySelectorAll('button, [role="tab"], [role="button"], input[type="range"], select, [data-action]')
  ).filter((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return isVisible(el, cs, r) && !el.disabled;
  });

  return {
    viewport: vw + 'x' + vh,
    scrollSize: Math.round(scrollW) + 'x' + Math.round(scrollH),
    horizontalOverflowPx,
    title: document.title || '(untitled)',
    fonts: [...fontFamilies].slice(0, 6),
    typographyScaleRatio: Number((maxFontSize / Math.max(12, bodyFontSize)).toFixed(2)),
    maxDisplayFontPx: Math.round(maxFontSize),
    bodyFontPx: Math.round(bodyFontSize),
    dominantSurfaces: topBgs,
    visibleControlCount: controls.length,
    canvases,
    svgs,
    clippedElements,
    overlaps,
    canvasOverlayCollisions,
    lowContrastItems,
    slopSignals,
  };
})()`;

const IN_PAGE_MONKEY_SCRIPT = `((async () => {
  function snapshotSignature() {
    const txt = document.body ? document.body.innerText.slice(0, 4000) : '';
    const classes = Array.from(document.querySelectorAll('[class],[aria-selected],[aria-pressed],[data-active],input'))
      .slice(0, 120)
      .map((e) => e.className + '|' + e.getAttribute('aria-selected') + '|' + e.getAttribute('data-active') + '|' + (e.value ?? ''))
      .join(';');
    const sigCanvas = document.createElement('canvas');
    sigCanvas.width = 16;
    sigCanvas.height = 16;
    const sigCtx = sigCanvas.getContext('2d', { willReadFrequently: true });
    const cvHash = Array.from(document.querySelectorAll('canvas'))
      .slice(0, 3)
      .map((c) => {
        try {
          if (!sigCtx || c.width <= 0 || c.height <= 0) return '';
          sigCtx.clearRect(0, 0, 16, 16);
          sigCtx.drawImage(c, 0, 0, 16, 16);
          const d = sigCtx.getImageData(0, 0, 16, 16).data;
          let h = 2166136261;
          for (let i = 0; i < d.length; i += 4) {
            h ^= (d[i] << 16) ^ (d[i + 1] << 8) ^ d[i + 2] ^ d[i + 3];
            h = Math.imul(h, 16777619);
          }
          return (h >>> 0).toString(16);
        } catch { return ''; }
      })
      .join('|');
    const styleVars = document.documentElement.getAttribute('style') || (document.body && document.body.getAttribute('style')) || '';
    return txt + '||' + classes + '||' + cvHash + '||' + styleVars;
  }

  const candidates = Array.from(
    document.querySelectorAll('button, [role="tab"], [data-action], input[type="range"]')
  ).filter((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || el.disabled) return false;
    if (r.width < 12 || r.height < 12) return false;
    const label = ((el.innerText || el.getAttribute('aria-label') || el.id || '') + '').toLowerCase();
    // Avoid download/print/navigation links that leave page
    if (/download|export|下载|导出|print|打印|reset|clear/i.test(label)) return false;
    return true;
  });

  // Pick up to 5 diverse interactive elements
  const picked = candidates.slice(0, 5);
  let mutatedCount = 0;
  const testedLabels = [];

  for (const el of picked) {
    const before = snapshotSignature();
    const label = ((el.innerText || el.getAttribute('aria-label') || el.getAttribute('data-action') || el.tagName) + '')
      .trim()
      .replace(/\\s+/g, ' ')
      .slice(0, 24);
    testedLabels.push(label || el.tagName.toLowerCase());
    try {
      if (el.tagName === 'INPUT' && el.type === 'range') {
        const min = Number(el.min || 0);
        const max = Number(el.max || 100);
        const nextVal = Number(el.value) === max ? min + (max - min) * 0.35 : min + (max - min) * 0.75;
        el.value = String(nextVal);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.click();
      }
      await new Promise((r) => setTimeout(r, 140));
      const after = snapshotSignature();
      if (after !== before) mutatedCount++;
    } catch {}
  }

  return {
    testedCount: picked.length,
    mutatedCount,
    testedLabels,
  };
})())`;

const HYDRATION_CHECK_SCRIPT = `(() => {
  const viteOverlay = document.querySelector('vite-error-overlay');
  if (viteOverlay) {
    const sr = viteOverlay.shadowRoot;
    const msg = sr ? (sr.textContent || '').replace(/\\s+/g, ' ').trim() : 'Vite compile error overlay';
    return { ready: true, overlayError: msg.slice(0, 360) };
  }
  const nextPortal = document.querySelector('nextjs-portal');
  if (nextPortal && nextPortal.shadowRoot) {
    const srText = (nextPortal.shadowRoot.textContent || '').replace(/\\s+/g, ' ').trim();
    if (/Failed to compile|Unhandled Runtime Error|Server Error|Build Error/i.test(srText)) {
      return { ready: true, overlayError: srText.slice(0, 360) };
    }
  }
  const mountRoots = ['#root', '#app', '#__next', '[data-v-app]'];
  let foundMountContainer = false;
  for (const sel of mountRoots) {
    const el = document.querySelector(sel);
    if (el) {
      foundMountContainer = true;
      if (el.children.length > 0 || (el.innerText || '').trim().length > 0) {
        return { ready: true, overlayError: '' };
      }
    }
  }
  if (!foundMountContainer && document.body && document.body.children.length > 0) {
    return { ready: true, overlayError: '' };
  }
  return { ready: false, overlayError: '' };
})()`;

async function waitForPageLoad(cdp, timeoutMs) {
  let resolved = false;
  const loadPromise = new Promise((resolve) => {
    cdp.on('Page.loadEventFired', () => {
      if (!resolved) {
        resolved = true;
        resolve('loaded');
      }
    });
  });
  const outcome = await Promise.race([
    loadPromise,
    new Promise((resolve) =>
      setTimeout(() => {
        if (!resolved) {
          resolved = true;
          resolve('timeout_stop');
        }
      }, timeoutMs)
    ),
  ]);
  if (outcome === 'timeout_stop') {
    await cdp.send('Page.stopLoading').catch(() => {});
  }
}

async function waitForFrameworkHydration(cdp, maxWaitMs = 3200) {
  const deadline = Date.now() + maxWaitMs;
  let overlayError = '';
  while (Date.now() < deadline) {
    try {
      const ev = await cdp.send('Runtime.evaluate', {
        expression: HYDRATION_CHECK_SCRIPT,
        returnByValue: true,
      });
      const val = ev?.result?.value;
      if (val?.overlayError) {
        overlayError = String(val.overlayError);
        break;
      }
      if (val?.ready) {
        break;
      }
    } catch {
      // ignore transient execution context navigation
    }
    await new Promise((r) => setTimeout(r, 110));
  }
  return overlayError;
}

async function main() {
  const gpuTag = USE_HARDWARE_GPU
    ? process.platform === 'darwin'
      ? 'metal'
      : 'hardware'
    : 'software';

  const fwSpec = LIVE_URL || ENTRY_ARG ? null : detectFrameworkWorkspace(WORKSPACE);
  const htmlFiles = LIVE_URL ? [] : findHtmlFiles(WORKSPACE);

  if (!LIVE_URL && !fwSpec && htmlFiles.length === 0) {
    console.log('[NO_HTML_DELIVERABLE]');
    return;
  }

  let targetHtml = { rel: LIVE_URL, size: 0 };
  if (!LIVE_URL && htmlFiles.length > 0) {
    htmlFiles.sort((a, b) => {
      if (ENTRY_ARG && a.rel === ENTRY_ARG) return -1;
      if (ENTRY_ARG && b.rel === ENTRY_ARG) return 1;
      if (a.rel === 'index.html') return -1;
      if (b.rel === 'index.html') return 1;
      return b.mtime - a.mtime;
    });
    targetHtml = htmlFiles[0];
  }

  const browserBin = findBrowserBinary();
  if (!browserBin) {
    const fallbackLabel = fwSpec ? `${fwSpec.frameworkKind}:${fwSpec.relDir}` : targetHtml.rel;
    console.log(`[BROWSER_UNAVAILABLE] Target=${fallbackLabel} (${targetHtml.size}B)`);
    return;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-cdp-profile-'));
  let fwHandle = null;
  let staticHandle = null;
  let server = null;
  let port = 0;
  let serverMode = LIVE_URL ? 'external-url' : 'static';
  let targetUrl = LIVE_URL;
  let entryLabel = LIVE_URL;
  let chromeProc = null;
  let cdp = null;

  const runtimeErrors = [];
  const consoleErrors = [];
  const local404s = [];
  const reqUrls = new Map();

  try {
    if (!LIVE_URL) {
      if (fwSpec) {
        try {
          fwHandle = await startFrameworkDevServer(fwSpec);
          serverMode = fwHandle.mode;
          port = fwHandle.port;
          targetUrl = fwHandle.url;
          entryLabel = `${fwSpec.frameworkKind}:${fwSpec.relDir}`;
          server = fwHandle.server ?? null;
        } catch (fwErr) {
          const errMsg = String(fwErr?.message || fwErr);
          runtimeErrors.push(`Framework DevServer 启动失败: ${errMsg.slice(0, 280)}`);
          if (htmlFiles.length === 0) {
            const failHeader = `[HEADLESS_BROWSER_VISUAL_PROBE status="DEFECTS_DETECTED" entry="${fwSpec.frameworkKind}:${fwSpec.relDir}" mode="${MODE}" server="devserver-failed" gpu="${gpuTag}"]`;
            if (args.json === 'true') {
              console.log(
                JSON.stringify(
                  {
                    statusTag: 'DEFECTS_DETECTED',
                    entry: `${fwSpec.frameworkKind}:${fwSpec.relDir}`,
                    serverMode: 'devserver-failed',
                    gpuMode: gpuTag,
                    runtimeErrors,
                    hardDefects: runtimeErrors,
                    craftWarnings: [],
                  },
                  null,
                  2
                )
              );
            } else {
              console.log(
                `${failHeader}\n• ❌ [客观视觉/交互硬缺陷 (必须修复)]:\n  - ${runtimeErrors[0]}`
              );
            }
            return;
          }
        }
      }

      if (!targetUrl) {
        staticHandle = await startStaticServer(WORKSPACE);
        server = staticHandle.server;
        port = staticHandle.port;
        serverMode = 'static';
        targetUrl = `http://127.0.0.1:${port}/${targetHtml.rel}`;
        entryLabel = targetHtml.rel;
      }
    }

    const launched = await launchHeadlessChrome(browserBin, userDataDir);
    chromeProc = launched.proc;
    cdp = new CDPClient(launched.pageWsUrl);
    await cdp.connect();

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        'Uncaught JS exception';
      runtimeErrors.push(String(desc).split('\n').slice(0, 3).join(' | ').slice(0, 260));
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const txt = (params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' ')
          .trim();
        if (txt && !/favicon\.ico/i.test(txt)) {
          consoleErrors.push(txt.slice(0, 240));
        }
      }
    });

    cdp.on('Network.requestWillBeSent', (params) => {
      if (params?.requestId && params?.request?.url) {
        reqUrls.set(params.requestId, params.request.url);
      }
    });

    cdp.on('Network.responseReceived', (params) => {
      const u = params?.response?.url || '';
      const status = Number(params?.response?.status || 200);
      const localPrefix = LIVE_URL ? LIVE_URL.replace(/\/$/, '') + '/' : `http://127.0.0.1:${port}/`;
      if (u.startsWith(localPrefix) && status >= 400 && !u.endsWith('/favicon.ico')) {
        local404s.push(`${status} ${u.replace(localPrefix, '')}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // Only throttle requestAnimationFrame (~20fps) when falling back to CPU software rasterizer;
    // on Apple M4 Metal / Hardware GPU keep native 60fps rAF while preserving WebGL drawing buffers!
    await cdp
      .send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const throttleCpuRaf = ${USE_CPU_RAF_THROTTLE ? 'true' : 'false'};
          if (throttleCpuRaf) {
            window.requestAnimationFrame = function(cb) {
              return setTimeout(() => {
                try { cb(performance.now()); } catch (e) { setTimeout(() => { throw e; }, 0); }
              }, 48);
            };
            window.cancelAnimationFrame = function(id) { clearTimeout(id); };
          }
          if (typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype.getContext) {
            const origGetCtx = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, attrs) {
              if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
                attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
              }
              return origGetCtx.call(this, type, attrs);
            };
          }
        })();`,
      })
      .catch(() => {});

    // Set Desktop 1440x900 @ 1.5x DPR for crisp Retina-grade typography/UI & fast multimodal ingestion
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: SCREENSHOT_DIR ? 1.5 : 1,
      mobile: false,
    });

    const loadDone = waitForPageLoad(cdp, 2800);
    await cdp.send('Page.navigate', { url: targetUrl });
    await loadDone;

    if (fwHandle) {
      const overlayErr = await waitForFrameworkHydration(cdp, 3200);
      if (overlayErr) {
        runtimeErrors.push(`Framework 编译错误蒙层: ${overlayErr}`);
      }
    }

    // Give requestAnimationFrame / canvas initial draw time to settle
    await new Promise((r) => setTimeout(r, USE_HARDWARE_GPU ? 200 : 320));

    const desktopEval = await cdp.send('Runtime.evaluate', {
      expression: IN_PAGE_AUDIT_SCRIPT,
      returnByValue: true,
    });
    const desktop = desktopEval?.result?.value || {};
    const scrollHeightNum = Number(String(desktop.scrollSize || '1440x900').split('x')[1] || 900);
    const capturedScreenshots = [];

    if (SCREENSHOT_DIR) {
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 8000).catch(() => null);
      if (shot?.data) {
        const p1 = path.join(SCREENSHOT_DIR, 'desktop-1440x900.png');
        fs.writeFileSync(p1, Buffer.from(shot.data, 'base64'));
        capturedScreenshots.push({ path: p1, label: 'Desktop_1440x900_FirstFold' });
      }
      // If page uses an intentional editorial scroll layout, also capture mid-page composition before monkey-testing
      if (MODE === 'full' && scrollHeightNum > 1180) {
        const midY = Math.min(820, Math.max(400, scrollHeightNum - 900));
        await cdp
          .send('Runtime.evaluate', { expression: `window.scrollTo(0, ${midY})` })
          .catch(() => {});
        await new Promise((r) => setTimeout(r, 150));
        const midShot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 8000).catch(() => null);
        if (midShot?.data) {
          const pMid = path.join(SCREENSHOT_DIR, 'desktop-scroll-mid.png');
          fs.writeFileSync(pMid, Buffer.from(midShot.data, 'base64'));
          capturedScreenshots.push({ path: pMid, label: `Desktop_1440x900_ScrollY_${midY}` });
        }
        await cdp
          .send('Runtime.evaluate', { expression: `window.scrollTo(0, 0)` })
          .catch(() => {});
        await new Promise((r) => setTimeout(r, 80));
      }
    }

    let interaction = null;
    let mobileOverflowPx = 0;
    let mobileAudit = null;

    if (MODE === 'full') {
      const monkeyEval = await cdp.send(
        'Runtime.evaluate',
        {
          expression: IN_PAGE_MONKEY_SCRIPT,
          awaitPromise: true,
          returnByValue: true,
        },
        6000
      );
      interaction = monkeyEval?.result?.value || null;

      if (SCREENSHOT_DIR && interaction?.mutatedCount > 0) {
        const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' }, 8000).catch(() => null);
        if (shot2?.data) {
          const pInt = path.join(SCREENSHOT_DIR, 'desktop-interacted.png');
          fs.writeFileSync(pInt, Buffer.from(shot2.data, 'base64'));
          capturedScreenshots.push({ path: pInt, label: 'Desktop_1440x900_AfterInteraction' });
        }
      }

      // Clean Mobile 390x844 full spatial & responsive audit:
      // Reload clean targetUrl if desktop monkey-testing mutated DOM state (e.g. opened drawers/modals/tabs)
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: SCREENSHOT_DIR ? 1.5 : 1,
        mobile: true,
      });
      if (interaction && interaction.mutatedCount > 0) {
        const mobLoadDone = waitForPageLoad(cdp, 1800);
        await cdp.send('Page.navigate', { url: targetUrl });
        await mobLoadDone;
        if (fwHandle) {
          await waitForFrameworkHydration(cdp, 1600);
        }
      }
      await new Promise((r) => setTimeout(r, 180));

      const mobEval = await cdp.send('Runtime.evaluate', {
        expression: IN_PAGE_AUDIT_SCRIPT,
        returnByValue: true,
      });
      mobileAudit = mobEval?.result?.value || {};
      mobileOverflowPx = Number(mobileAudit.horizontalOverflowPx || 0);

      if (SCREENSHOT_DIR) {
        const mobShot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 8000).catch(() => null);
        if (mobShot?.data) {
          const pMob = path.join(SCREENSHOT_DIR, 'mobile-390x844.png');
          fs.writeFileSync(pMob, Buffer.from(mobShot.data, 'base64'));
          capturedScreenshots.push({ path: pMob, label: 'Mobile_390x844_Viewport' });
        }
      }
    }

    // Build structured, high-signal report for main model / Art Director Verifier
    const hardDefects = [];
    const craftWarnings = [];

    if (runtimeErrors.length > 0) {
      hardDefects.push(`JS 运行时未捕获异常 (${runtimeErrors.length} 处): ${runtimeErrors.slice(0, 3).join(' ; ')}`);
    }
    if (consoleErrors.length > 0) {
      hardDefects.push(`Console Error 报错 (${consoleErrors.length} 处): ${consoleErrors.slice(0, 3).join(' ; ')}`);
    }
    if (local404s.length > 0) {
      hardDefects.push(`本地静态资源 404 缺失: ${local404s.slice(0, 4).join(', ')}`);
    }
    if ((desktop.horizontalOverflowPx || 0) > 4) {
      hardDefects.push(`桌面端 1440x900 发生横向布局溢出 (+${desktop.horizontalOverflowPx}px)`);
    }
    if (Array.isArray(desktop.canvases) && desktop.canvases.length > 0) {
      const anyCanvasInFirstFold = desktop.canvases.some((c) => c.inFirstFold);
      for (const cv of desktop.canvases) {
        if (cv.isBlank) {
          hardDefects.push(`画布 ${cv.selector} (${cv.cssBox}) 处于空白未渲染或零尺寸状态 (uniqueColors=${cv.uniqueSampleColors})`);
        } else if (!anyCanvasInFirstFold && scrollHeightNum <= 1150 && !cv.inFirstFold) {
          craftWarnings.push(`主画布 ${cv.selector} (${cv.cssBox}) 未处于 1440x900 首屏黄金视口内`);
        }
      }
    }
    if (Array.isArray(desktop.overlaps) && desktop.overlaps.length > 0) {
      hardDefects.push(`DOM 元素物理碰撞遮挡: ${desktop.overlaps.join(' ; ')}`);
    }
    if (Array.isArray(desktop.canvasOverlayCollisions) && desktop.canvasOverlayCollisions.length > 0) {
      hardDefects.push(`Canvas 与无底衬 DOM 文本重影打架: ${desktop.canvasOverlayCollisions.join(' ; ')}`);
    }
    if (Array.isArray(desktop.clippedElements) && desktop.clippedElements.length > 0) {
      hardDefects.push(`文案被容器 overflow:hidden 截断: ${desktop.clippedElements.join(' ; ')}`);
    }
    if (Array.isArray(desktop.lowContrastItems) && desktop.lowContrastItems.length > 0) {
      hardDefects.push(`文字可读性对比度不及格: ${desktop.lowContrastItems.join(' ; ')}`);
    }
    if (Array.isArray(desktop.slopSignals) && desktop.slopSignals.length > 0) {
      craftWarnings.push(`审美警报: ${desktop.slopSignals.join(' ; ')}`);
    }
    if ((desktop.typographyScaleRatio || 1) < 1.6) {
      craftWarnings.push(`排印字号层级扁平 (主标题/正文字号比仅 ${desktop.typographyScaleRatio}:1，缺乏视觉张力)`);
    }
    if (interaction && interaction.testedCount >= 2 && interaction.mutatedCount === 0) {
      hardDefects.push(
        `交互假死警报: 实测点击/拨动了 ${interaction.testedCount} 个控件 (${interaction.testedLabels.join(', ')})，但 DOM/样式/画布未产生任何状态响应`
      );
    }
    if (MODE === 'full' && mobileAudit) {
      const desktopOverlapSet = new Set(desktop.overlaps || []);
      const mobileOnlyOverlaps = (mobileAudit.overlaps || []).filter(
        (o) => !desktopOverlapSet.has(o)
      );
      if (mobileOnlyOverlaps.length > 0) {
        hardDefects.push(
          `移动端 390x844 专属 DOM 物理碰撞遮挡: ${mobileOnlyOverlaps.join(' ; ')}`
        );
      }
      const desktopClippedSet = new Set(desktop.clippedElements || []);
      const mobileOnlyClipped = (mobileAudit.clippedElements || []).filter(
        (c) => !desktopClippedSet.has(c)
      );
      if (mobileOnlyClipped.length > 0) {
        hardDefects.push(`移动端 390x844 专属文案截断: ${mobileOnlyClipped.join(' ; ')}`);
      }
      if (mobileOverflowPx > 24) {
        craftWarnings.push(
          `移动端 390x844 存在横向溢出 (+${mobileOverflowPx}px)，建议补充 @media 响应式适配`
        );
      }
    }

    const statusTag =
      hardDefects.length > 0
        ? 'DEFECTS_DETECTED'
        : craftWarnings.length > 0
          ? 'PASS_WITH_WARNINGS'
          : 'CLEAN_PASS';

    const reportLines = [
      `[HEADLESS_BROWSER_VISUAL_PROBE status="${statusTag}" entry="${entryLabel}" mode="${MODE}" server="${serverMode}" gpu="${gpuTag}"]`,
      `• 真实渲染视口: Desktop=${desktop.viewport} (scroll=${desktop.scrollSize}, overflowX=${desktop.horizontalOverflowPx}px)` +
        (MODE === 'full'
          ? ` | Mobile=390x844 (overflowX=${mobileOverflowPx}px, overlaps=${(mobileAudit?.overlaps || []).length})`
          : ''),
      `• 排印与表面实测: 字族=[${(desktop.fonts || []).join(', ')}] | 字阶比=${desktop.typographyScaleRatio}:1 (max=${desktop.maxDisplayFontPx}px / body=${desktop.bodyFontPx}px) | 主表面色=[${(desktop.dominantSurfaces || []).slice(0, 4).join(' | ')}]`,
      `• 图形与交互实测: 可见交互控件=${desktop.visibleControlCount} 个` +
        (desktop.canvases?.length
          ? ` | Canvas=${desktop.canvases.map((c) => `${c.selector}(${c.cssBox}, colors=${c.uniqueSampleColors}, firstFold=${c.inFirstFold})`).join(', ')}`
          : '') +
        (desktop.svgs?.length
          ? ` | SVG=${desktop.svgs.map((s) => `${s.selector}(${s.cssBox}, nodes=${s.primitives})`).join(', ')}`
          : '') +
        (interaction
          ? ` | 真实点击压测=${interaction.mutatedCount}/${interaction.testedCount} 个控件触发真实状态流转 [${interaction.testedLabels.join(', ')}]`
          : ''),
    ];

    if (hardDefects.length > 0) {
      reportLines.push('• ❌ [客观视觉/交互硬缺陷 (必须修复)]:');
      for (const d of hardDefects) reportLines.push(`  - ${d}`);
    }
    if (craftWarnings.length > 0) {
      reportLines.push('• ⚠️ [构图与审美质感提示]:');
      for (const w of craftWarnings) reportLines.push(`  - ${w}`);
    }
    if (hardDefects.length === 0 && craftWarnings.length === 0) {
      reportLines.push('• ✅ 零 JS 异常、零重叠截断、对比度合规且真实交互流转有效。');
    }
    if (capturedScreenshots.length > 0) {
      reportLines.push('• [CAPTURED_SCREENSHOTS]:');
      for (const s of capturedScreenshots) {
        reportLines.push(`  - SCREENSHOT_PATH: ${s.path} | label=${s.label}`);
      }
    }

    if (args.json === 'true') {
      console.log(
        JSON.stringify(
          {
            statusTag,
            entry: entryLabel,
            serverMode,
            gpuMode: gpuTag,
            desktop,
            mobileAudit,
            mobileOverflowPx,
            interaction,
            capturedScreenshots,
            runtimeErrors,
            consoleErrors,
            local404s,
            hardDefects,
            craftWarnings,
          },
          null,
          2
        )
      );
    } else {
      console.log(reportLines.join('\n'));
    }
  } finally {
    cdp?.close();
    killProcessTree(chromeProc);
    if (fwHandle?.proc) {
      killProcessTree(fwHandle.proc);
    }
    if (server) {
      await new Promise((r) => server.close(() => r()));
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.log(`[BROWSER_PROBE_ERROR] ${String(err?.message || err)}`);
  process.exit(0);
});
