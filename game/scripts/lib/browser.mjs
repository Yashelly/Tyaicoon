// Shared Playwright helpers for the benchmark and screenshot scripts.
// playwright-core is used (not playwright) so that installing it never downloads browsers:
// the scripts drive the system Google Chrome by default, or a cached Playwright headless shell.
import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';

export function parseArgs(argv, defaults = {}) {
  const out = {...defaults};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

function cachedHeadlessShell() {
  const root = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const sub of readdirSync(join(root, dir))) {
      const exe = join(root, dir, sub, 'chrome-headless-shell');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

// gpu: 'metal' asks ANGLE for the Metal backend (real GPU on macOS); 'default' lets Chrome choose;
// 'swiftshader' forces the CPU rasteriser. The renderer actually used is read back by gpuInfo().
export async function launch({browser = 'chrome', gpu = 'metal', headed = false, uncapped = false} = {}) {
  const args = ['--ignore-gpu-blocklist', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--hide-scrollbars'];
  if (gpu === 'metal') args.push('--use-angle=metal', '--enable-gpu');
  else if (gpu === 'swiftshader') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  else if (gpu !== 'default') throw new Error(`Unknown --gpu ${gpu}`);
  if (uncapped) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
  const options = {headless: !headed, args};
  if (browser === 'chrome') options.channel = 'chrome';
  else if (browser === 'headless-shell') {
    options.executablePath = cachedHeadlessShell();
    if (!options.executablePath) throw new Error('No cached Playwright chromium_headless_shell found.');
  } else options.executablePath = browser;
  const instance = await chromium.launch(options);
  return {instance, launch: {browser, executable: options.executablePath ?? 'channel:chrome',
    version: instance.version(), headless: !headed, gpu_mode: gpu, uncapped, args}};
}

export async function gpuInfo(page) {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return {webgl2: false};
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      webgl2: true,
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      max_texture_size: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    };
  });
}

export async function canvasInfo(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#viewport canvas');
    return canvas ? {canvas_width: canvas.width, canvas_height: canvas.height,
      css_width: canvas.clientWidth, css_height: canvas.clientHeight,
      device_pixel_ratio: window.devicePixelRatio} : null;
  });
}

// Keep normal frame and worker scheduling while exercising wall-clock playback on a dated fixture.
export async function installReplayClock(page, initialTime = null) {
  await page.addInitScript(initial => {
    const wallNow = Date.now.bind(Date);
    let offset = 0, fixed, saved;
    // Following a trip can navigate to the next street tile. Keep the
    // synthetic wall time on that navigation just as the real clock persists.
    const key='city-test-wall-clock';
    try { saved=JSON.parse(sessionStorage.getItem(key)); } catch {}
    window.setReplayWallTime = (iso, freeze = false) => {
      const instant = Date.parse(iso);
      offset = instant - wallNow();
      fixed = freeze ? instant : undefined;
      try { sessionStorage.setItem(key,JSON.stringify({offset,fixed})); } catch {}
    };
    if(saved && Number.isFinite(saved.offset)){
      offset=saved.offset;fixed=saved.fixed;
    }else if (initial) window.setReplayWallTime(initial);
    Date.now = () => fixed ?? wallNow() + offset;
  }, initialTime);
}

export function withParams(url, params) {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return target.toString();
}

export function watchConsole(page) {
  const messages = [];
  page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') messages.push(`${msg.type()}: ${msg.text()}`); });
  page.on('pageerror', error => messages.push(`pageerror: ${error.message}`));
  return messages;
}
