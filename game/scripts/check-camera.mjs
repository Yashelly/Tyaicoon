// SPDX-License-Identifier: GPL-3.0-or-later
// Scripted input test for the game camera.
// Drives real mouse input (Playwright) and synthetic trackpad wheel events against a running preview and checks:
//   - drag: the ground point grabbed stays within 2 px of the cursor at every step;
//   - wheel and pinch zoom: the ground point under the cursor stays within 2 px while the zoom settles;
//   - two-finger scroll: the ground point under the cursor moves by the scroll delta;
//   - flights (flyTo, double-click, Home key) end on their target;
//   - keyboard WASD / Q / R moves, rotates, tilts; the camera stays above terrain and roofs;
//   - zooming from eye level to the whole bounds keeps the haze beyond the ground in view (no fog wall).
// Usage: node game/scripts/check-camera.mjs --url <preview url> [--width 1440 --height 900] [--headed]
//        [--out result.json] [--shots <dir>]
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gpuInfo, launch, parseArgs, watchConsole, withParams} from './lib/browser.mjs';

const opts = parseArgs(process.argv.slice(2), {width: '1440', height: '900', gpu: 'metal', browser: 'chrome', timeout: '300'});
if (!opts.url) throw new Error('--url is required');
const LIMIT_PX = 2;
const checks = [];
const record = (name, pass, detail) => { checks.push({name, pass, ...detail}); process.stderr.write(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}\n`); };

const {instance, launch: launchInfo} = await launch(opts);
let result;
try {
  const context = await instance.newContext({viewport: {width: +opts.width, height: +opts.height}});
  const page = await context.newPage();
  const consoleMessages = watchConsole(page);
  await page.addInitScript(() => { localStorage.setItem('control-goals-v1', '[]'); sessionStorage.setItem('entry-hint-seen', '1'); });
  await page.goto(withParams(opts.url, {survey: '0'}), {waitUntil: 'load'});
  await page.waitForFunction(() => window.__sceneReady && window.__viewer?.camera, null, {timeout: +opts.timeout * 1000, polling: 250});
  await page.evaluate(() => window.__sceneReady);
  await page.evaluate(() => window.__viewer.camera.settle());
  const shot = async name => {
    if (!opts.shots) return;
    mkdirSync(String(opts.shots), {recursive: true});
    await page.screenshot({path: join(String(opts.shots), `${name}.png`)});
  };
  await shot('00-home');
  const rect = await page.evaluate(() => window.__viewer.camera.rect());
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ground = (x, y) => page.evaluate(([x, y]) => window.__viewer.camera.groundAt(x, y), [x, y]);
  const project = p => page.evaluate(p => window.__viewer.camera.project(p), p);
  const error = async (point, x, y) => { const s = await project(point); return Math.hypot(s.x - x, s.y - y); };
  const idle = () => page.evaluate(() => window.__viewer.camera.idle());
  const pose = () => page.evaluate(() => window.__viewer.camera.pose());
  const goHome = async () => { await page.evaluate(() => window.__viewer.camera.home()); await idle(); };

  // 1. Mouse drag (ground grab).
  {
    const start = {x: cx - 150, y: cy + 60};
    const point = await ground(start.x, start.y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    let worst = 0;
    for (let i = 1; i <= 24; i++) {
      const x = start.x + i * 14, y = start.y - i * 6;
      await page.mouse.move(x, y);
      await frame();
      worst = Math.max(worst, await error(point, x, y));
    }
    await page.mouse.up();
    record('mouse drag keeps the ground point under the cursor', worst <= LIMIT_PX, {worst_px: +worst.toFixed(3), steps: 24});
    await idle();
    await shot('01-after-drag');
  }
  // 2. Right-drag is a pan alias.
  {
    await goHome();
    const start = {x: cx + 100, y: cy + 100};
    const point = await ground(start.x, start.y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({button: 'right'});
    let worst = 0;
    for (let i = 1; i <= 10; i++) { await page.mouse.move(start.x - i * 15, start.y - i * 5); await frame(); worst = Math.max(worst, await error(point, start.x - i * 15, start.y - i * 5)); }
    await page.mouse.up({button: 'right'});
    record('right-drag pans like left-drag', worst <= LIMIT_PX, {worst_px: +worst.toFixed(3)});
    await idle();
  }
  // 3. Mouse wheel zoom toward the cursor, measured in every frame of the settle.
  // Mouse wheels send whole steps (here 100 px per notch, as on Windows and Linux; Chromium on macOS sends
  // multiples of 4.000244140625); fractional deltas are classified as trackpad scrolling.
  for (const [name, delta] of [['in', -300], ['out', 300]]) {
    await goHome();
    const at = {x: cx + 220, y: cy - 40};
    const point = await ground(at.x, at.y);
    await page.mouse.move(at.x, at.y);
    const before = (await pose()).distance;
    let worst = 0;
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, delta / 3); await frame(); worst = Math.max(worst, await error(point, at.x, at.y)); }
    for (let i = 0; i < 30 && (await pose()).busy; i++) { await frame(); worst = Math.max(worst, await error(point, at.x, at.y)); }
    worst = Math.max(worst, await error(point, at.x, at.y));
    const after = (await pose()).distance;
    record(`wheel zoom ${name} keeps the cursor point`, worst <= LIMIT_PX && (delta < 0 ? after < before : after > before),
      {worst_px: +worst.toFixed(3), distance_before_m: +before.toFixed(1), distance_after_m: +after.toFixed(1)});
  }
  // 4. Trackpad pinch (wheel + ctrlKey, small fractional deltas) toward the cursor.
  {
    await goHome();
    const at = {x: cx - 260, y: cy + 80};
    const point = await ground(at.x, at.y);
    const before = (await pose()).distance;
    let worst = 0;
    for (let i = 0; i < 20; i++) {
      await page.evaluate(([x, y]) => document.querySelector('#viewport canvas').dispatchEvent(new WheelEvent('wheel',
        {clientX: x, clientY: y, deltaY: -3.7, ctrlKey: true, bubbles: true, cancelable: true})), [at.x, at.y]);
      await frame();
      worst = Math.max(worst, await error(point, at.x, at.y));
    }
    await idle();
    worst = Math.max(worst, await error(point, at.x, at.y));
    const after = (await pose()).distance;
    record('trackpad pinch zooms toward the cursor', worst <= LIMIT_PX && after < before,
      {worst_px: +worst.toFixed(3), distance_before_m: +before.toFixed(1), distance_after_m: +after.toFixed(1)});
  }
  // 5. Trackpad two-finger scroll moves the map with the fingers.
  {
    await goHome();
    const at = {x: cx, y: cy + 50};
    const point = await ground(at.x, at.y);
    // Each event moves the ground point under the cursor by the event's delta (with the fingers).
    let worst = 0;
    for (let i = 0; i < 12; i++) {
      const under = await ground(at.x, at.y);
      await page.evaluate(([x, y]) => document.querySelector('#viewport canvas').dispatchEvent(new WheelEvent('wheel',
        {clientX: x, clientY: y, deltaX: 6.5, deltaY: 3.25, bubbles: true, cancelable: true})), [at.x, at.y]);
      await frame();
      worst = Math.max(worst, await error(under, at.x - 6.5, at.y - 3.25));
    }
    record('two-finger scroll moves the ground point by the scroll delta', worst <= LIMIT_PX, {worst_px: +worst.toFixed(3), events: 12, delta_px: [6.5, 3.25]});
  }
  // 6. Programmatic flight ends on target.
  {
    await goHome();
    const home = await pose();
    // A goal inside the camera bounds (flights outside are clamped to them).
    const b = await page.evaluate(() => window.__viewer.camera.experience.bounds);
    const goal = {target: {x: b.minX + (b.maxX - b.minX) * 0.7, y: 0, z: b.minZ + (b.maxZ - b.minZ) * 0.35}, distance: home.distance * 0.6, azimuth: home.azimuth + 0.8, polar: 0.9};
    goal.target.y = await page.evaluate(g => window.__viewer.camera.elevation(g.target.x, g.target.z), goal);
    const t0 = Date.now();
    const landed = await page.evaluate(g => window.__viewer.camera.flyTo(g), goal);
    const seconds = (Date.now() - t0) / 1000;
    const end = await pose();
    const off = Math.hypot(end.target.x - goal.target.x, end.target.z - goal.target.z);
    record('flight ends on its target', landed && off < 0.5 && Math.abs(end.distance - goal.distance) < 0.5 && seconds >= 0.5 && seconds <= 2.2,
      {target_error_m: +off.toFixed(3), distance_error_m: +Math.abs(end.distance - goal.distance).toFixed(3), seconds});
    // A long hop (across the bounds, corner to corner) rises above both ends.
    const near = Math.min(home.distance, Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 8);
    await page.evaluate(g => window.__viewer.camera.flyTo(g, {instant: true}), {target: {x: b.minX, y: home.target.y, z: b.minZ}, distance: near});
    await idle();
    let peak = 0;
    const far = {target: {x: b.maxX, y: home.target.y, z: b.maxZ}, distance: near};
    const flying = page.evaluate(g => window.__viewer.camera.flyTo(g), far);
    for (let i = 0; i < 40; i++) { peak = Math.max(peak, (await pose()).distance); await frame(); }
    await flying;
    record('long flight zooms out and back in', peak > near * 1.5, {hop_m: +Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ).toFixed(0), start_end_distance_m: +near.toFixed(0), peak_distance_m: +peak.toFixed(0)});
  }
  // 7. Double-click flies to the point.
  {
    await goHome();
    const at = {x: cx + 120, y: cy + 90};
    const point = await ground(at.x, at.y);
    await page.mouse.dblclick(at.x, at.y);
    await frame();
    await idle();
    const end = await pose();
    const off = Math.hypot(end.target.x - point.x, end.target.z - point.z);
    record('double-click flies to the point', off < 3, {target_error_m: +off.toFixed(2), distance_m: +end.distance.toFixed(0)});
  }
  // 8. Keyboard.
  {
    await goHome();
    await page.mouse.move(cx, cy);
    const a = await pose();
    await page.keyboard.down('KeyW'); await page.waitForTimeout(500); await page.keyboard.up('KeyW');
    const b = await pose();
    const forward = {x: -Math.sin(a.azimuth), z: -Math.cos(a.azimuth)};
    const moved = (b.target.x - a.target.x) * forward.x + (b.target.z - a.target.z) * forward.z;
    record('W moves forward', moved > a.distance * 0.2, {moved_m: +moved.toFixed(1)});
    await page.keyboard.down('KeyQ'); await page.waitForTimeout(300); await page.keyboard.up('KeyQ');
    const c = await pose();
    record('Q rotates', Math.abs(c.azimuth - b.azimuth) > 0.2, {azimuth_change_rad: +(c.azimuth - b.azimuth).toFixed(3)});
    await page.keyboard.down('KeyR'); await page.waitForTimeout(300); await page.keyboard.up('KeyR');
    const d = await pose();
    record('R tilts', Math.abs(d.polar - c.polar) > 0.1, {polar_change_rad: +(d.polar - c.polar).toFixed(3)});
    await page.keyboard.press('Home');
    await frame();
    await idle();
    const e = await pose();
    const home = await page.evaluate(() => window.__viewer.camera.experience.home);
    record('Home key returns to the home view', Math.hypot(e.target.x - home.target.x, e.target.z - home.target.z) < 0.5,
      {target_error_m: +Math.hypot(e.target.x - home.target.x, e.target.z - home.target.z).toFixed(3)});
  }
  // 8b. Street level next to a building (M1 review): drag the map toward a facade twice. The camera must keep its
  // viewing angle (no tipping onto the roofs) and stay clear of every surface.
  {
    const spot = await page.evaluate(() => {
      const cam = window.__viewer.camera, h = cam.experience.home.target;
      const roof = (x, z) => cam.surface(x, z) - cam.elevation(x, z);
      const open = (x, z) => [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]].every(([dx, dz]) => roof(x + dx, z + dz) < 0.3);
      for (let r = 20; r <= 500; r += 20) for (let a = 0; a < 16; a++) {
        const bx = h.x + r * Math.cos(a * Math.PI / 8), bz = h.z + r * Math.sin(a * Math.PI / 8);
        if (roof(bx, bz) < 6) continue;
        // Open ground 35 m from the building, facing it.
        for (let b = 0; b < 8; b++) {
          const ux = Math.cos(b * Math.PI / 4), uz = Math.sin(b * Math.PI / 4);
          const cx = bx + ux * 35, cz = bz + uz * 35;
          if (!open(cx, cz)) continue;
          // Walk toward the building until the facade: the first built sample.
          let wall = 35;
          for (let t = 34; t >= 0; t--) if (roof(bx + ux * t, bz + uz * t) > 3) { wall = t; break; }
          return {camera: {x: cx, z: cz}, toward: {x: -ux, z: -uz}, wall: 35 - wall, roof_m: roof(bx, bz)};
        }
      }
      return null;
    });
    if (!spot) record('street-level drag toward a building keeps the view angle and clearance', false, {reason: 'no building with open ground found near home'});
    else {
      const polar = 76 * Math.PI / 180, distance = 8;
      // The target lies ahead of the camera, toward the building; the camera sits on the open ground.
      const ahead = distance * Math.sin(polar);
      const target = {x: spot.camera.x + spot.toward.x * ahead, z: spot.camera.z + spot.toward.z * ahead};
      target.y = await page.evaluate(t => window.__viewer.camera.elevation(t.x, t.z), target);
      await page.evaluate(([t, d, p, az]) => window.__viewer.camera.flyTo({target: t, distance: d, polar: p, azimuth: az}, {instant: true}),
        [target, distance, polar, Math.atan2(-spot.toward.x, -spot.toward.z)]);
      await page.evaluate(() => window.__viewer.camera.settle());
      const before = await pose();
      await shot('08b-facade-before');
      let worstTilt = 0, worstClear = Infinity;
      // Pulling the ground toward the viewer (cursor moving down) walks the camera toward the facade; two such
      // drags reach it at street speed. Then one drag back out.
      for (const direction of [1, 1, -1]) {
        // Ground 20–30 m ahead lies a little below the horizon at eye level; pulling it to the lower edge
        // brings the camera that far forward.
        const start = cy + (direction > 0 ? -170 : 230);
        await page.mouse.move(cx, start);
        await page.mouse.down();
        for (let i = 1; i <= 20; i++) {
          await page.mouse.move(cx, start + direction * i * 20);
          await frame();
          const now = await pose();
          const surface = await page.evaluate(p => window.__viewer.camera.surface(p.position[0], p.position[2]), now);
          worstTilt = Math.max(worstTilt, Math.abs(now.polar - before.polar));
          worstClear = Math.min(worstClear, now.position[1] - surface);
        }
        await page.mouse.up();
        await idle();
      }
      const after = await pose();
      const surface = await page.evaluate(p => window.__viewer.camera.surface(p.position[0], p.position[2]), after);
      worstClear = Math.min(worstClear, after.position[1] - surface);
      await shot('08b-facade-after');
      const tiltDeg = worstTilt * 180 / Math.PI;
      record('street-level drag toward a building keeps the view angle and clearance', tiltDeg <= 3 && worstClear >= 1.5,
        {worst_tilt_change_deg: +tiltDeg.toFixed(2), least_clearance_m: +worstClear.toFixed(2), building_height_m: +spot.roof_m.toFixed(1),
          moved_m: +Math.hypot(after.position[0] - before.position[0], after.position[2] - before.position[2]).toFixed(1)});
    }
  }
  // 9. Continuous zoom range: eye level to the whole bounds. Haze must stay beyond the ground in view.
  {
    await goHome();
    await page.mouse.move(cx, cy);
    const samples = [];
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, -500);
      await page.waitForTimeout(60);
    }
    await idle();
    const blocked = await pose();
    const under = await page.evaluate(p => window.__viewer.camera.surface(p.position[0], p.position[2]), blocked);
    record('zooming in toward the screen centre never goes under terrain or a roof', blocked.position[1] >= under + 1.0,
      {distance_m: +blocked.distance.toFixed(2), camera_y: +blocked.position[1].toFixed(2), surface_y: +under.toFixed(2)});
    // Eye level over open ground: the first point on a ring around home where the ground is not built over.
    const open = await page.evaluate(() => {
      const cam = window.__viewer.camera, h = cam.experience.home.target;
      for (let r = 40; r <= 600; r += 40) for (let a = 0; a < 12; a++) {
        const x = h.x + r * Math.cos(a * Math.PI / 6), z = h.z + r * Math.sin(a * Math.PI / 6);
        let clear = true;
        for (const [dx, dz] of [[0, 0], [0, 12], [12, 0], [-12, 0], [0, -12]]) if (cam.surface(x + dx, z + dz) - cam.elevation(x + dx, z + dz) > 0.5) clear = false;
        if (clear) return {x, z};
      }
      return null;
    });
    if (open) await page.evaluate(o => window.__viewer.camera.flyTo({target: {x: o.x, y: window.__viewer.camera.elevation(o.x, o.z), z: o.z}, distance: 150}), open);
    await idle();
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 30; i++) { await page.mouse.wheel(0, -500); await page.waitForTimeout(60); }
    await idle();
    const low = await pose();
    const surface = await page.evaluate(p => window.__viewer.camera.surface(p.position[0], p.position[2]), low);
    record('eye level reachable over open ground, above the surface', low.distance <= 12 && low.position[1] >= surface + 1.0,
      {distance_m: +low.distance.toFixed(2), camera_height_m: +(low.position[1] - surface).toFixed(2), polar_deg: +(low.polar * 180 / Math.PI).toFixed(1)});
    await shot('09-eye-level');
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(60);
      if (i % 6 === 0) { const p = await pose(); samples.push({distance_m: +p.distance.toFixed(0), polar_deg: +(p.polar * 180 / Math.PI).toFixed(1), fog_near_m: p.fogNear, load_radius_m: p.loadRadius}); }
    }
    await idle();
    const high = await pose();
    const exp = await page.evaluate(() => window.__viewer.camera.experience);
    samples.push({distance_m: +high.distance.toFixed(0), polar_deg: +(high.polar * 180 / Math.PI).toFixed(1), fog_near_m: high.fogNear, load_radius_m: high.loadRadius});
    await shot('09-whole-bounds');
    // No fog wall: the haze starts at least 4 camera distances away whenever it is on.
    const wall = samples.filter(s => s.fog_near_m < 1e8 && s.fog_near_m < 4 * s.distance_m);
    record('zoom out to the whole bounds without a fog wall', high.distance >= exp.maxDistance * 0.95 && !wall.length,
      {max_distance_m: +exp.maxDistance.toFixed(0), reached_m: +high.distance.toFixed(0), samples});
  }
  result = {url: page.url(), browser: launchInfo, gpu: await gpuInfo(page), viewport: {width: +opts.width, height: +opts.height},
    pass: checks.every(c => c.pass), checks, console: consoleMessages.filter(m => !m.startsWith('warning'))};
  await context.close();
} finally {
  await instance.close();
}
if (opts.out) writeFileSync(String(opts.out), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(JSON.stringify({pass: result.pass, failed: result.checks.filter(c => !c.pass).map(c => c.name)}) + '\n');
process.exitCode = result.pass ? 0 : 1;
