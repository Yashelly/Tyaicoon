import test from 'node:test';
import assert from 'node:assert/strict';
import {placeDetails, easeTarget, thingBox, wholeCut, sheetClear, edgeFade} from '../src/hud/details-place.js';

const view = {width: 800, height: 600}, reserve = {top: 58, right: 64, bottom: 96, left: 12};
const size = {w: 250, h: 180};
const rectOf = (p, s = size) => ({left: p.x, top: p.y, right: p.x + s.w, bottom: p.y + s.h});
const overlaps = (a, b) => a.left < b.right - 4 && a.right > b.left + 4 && a.top < b.bottom - 4 && a.bottom > b.top + 4;
const onScreen = r => r.left >= reserve.left - .5 && r.right <= view.width - reserve.right + .5 && r.top >= reserve.top - .5 && r.bottom <= view.height - reserve.bottom + .5;

test('above when there is room: on the leader, centred, clear of the thing', () => {
  const box = {left: 360, right: 460, top: 330, bottom: 420};
  const p = placeDetails({anchor: {x: 410, y: 335}, box, size, view, reserve});
  assert.equal(p.mode, 'above');
  assert.ok(p.clear && onScreen(rectOf(p)) && !overlaps(rectOf(p), box));
  assert.equal(p.leader, null, 'the name leader joins them');
  assert.equal(p.y + size.h, 330 - 40);
});

test('a close view (no room above): beside, on the freer side, near the thing, never over it', () => {
  const box = {left: 120, right: 420, top: 170, bottom: 470};   // a facade filling the left half
  const p = placeDetails({anchor: {x: 270, y: 175}, box, size, view, reserve});
  assert.equal(p.mode, 'right');
  assert.ok(p.clear && !overlaps(rectOf(p), box) && onScreen(rectOf(p)));
  assert.ok(p.x - box.right < 40, 'close to the thing, not across the screen');
  assert.ok(p.leader && p.leader.x1 === 270);
});

test('the side is chosen after clamping: a side that only fits by sliding over the thing does not count', () => {
  const box = {left: 470, right: 640, top: 120, bottom: 460};   // more free screen on the left, but the right is too narrow anyway
  const p = placeDetails({anchor: {x: 555, y: 125}, box, size, view, reserve});
  assert.equal(p.mode, 'left');
  assert.ok(!overlaps(rectOf(p), box));
  const tight = {left: 230, right: 560, top: 120, bottom: 460};   // neither side has 250 px: below, else not clear
  const q = placeDetails({anchor: {x: 395, y: 125}, box: tight, size, view, reserve});
  assert.ok(q.mode === 'below' || q.clear === false);
  if (q.clear) assert.ok(!overlaps(rectOf(q), tight));
});

test('near the three edges: stays on the screen and clear of the thing', () => {
  for (const [anchor, box] of [[{x: 60, y: 300}, {left: 20, right: 110, top: 296, bottom: 380}], [{x: 720, y: 300}, {left: 670, right: 735, top: 296, bottom: 380}], [{x: 400, y: 90}, {left: 340, right: 460, top: 86, bottom: 190}]]) {
    const p = placeDetails({anchor, box, size, view, reserve});
    assert.ok(p.clear, JSON.stringify({anchor, p}));
    assert.ok(onScreen(rectOf(p)) && !overlaps(rectOf(p), box), JSON.stringify({anchor, p}));
  }
});

test('no jumps: the previous side is kept while it stays clear, even when the other side becomes freer', () => {
  let previous = null;
  const modes = [];
  for (let x = 250; x <= 560; x += 10) {   // the thing drifts right as the camera turns
    const box = {left: x - 60, right: x + 60, top: 120, bottom: 420};
    const p = placeDetails({anchor: {x, y: 125}, box, size, view, reserve, previous});
    modes.push(p.mode); previous = p.mode;
  }
  const changes = modes.filter((m, i) => i && m !== modes[i - 1]).length;
  assert.ok(changes <= 1, `side changes: ${modes.join(',')}`);
});

test('nothing stands clear: the least covered beside placement, flagged for an ease', () => {
  const box = {left: 20, right: 720, top: 70, bottom: 500};
  const p = placeDetails({anchor: {x: 370, y: 75}, box, size, view, reserve});
  assert.equal(p.clear, false);
  assert.ok(['left', 'right'].includes(p.mode));
  // Bigger than the free screen: no camera position would leave a clear spot, so no ease.
  assert.equal(easeTarget({anchor: {x: 370, y: 75}, box, size, view, reserve}), null);
  // A thing that fits but stands at the top: the ease brings it down to the screen's middle.
  const mid = {left: 300, right: 440, top: 60, bottom: 200};
  const want = easeTarget({anchor: {x: 370, y: 65}, box: mid, size, view, reserve});
  assert.ok(want && want.y > 65 && want.x > 300 && want.x < 500);
});

test('a thing without a screen box gets a small one around its anchor', () => {
  const b = thingBox({x: 100, y: 100}, null);
  assert.ok(b.left < 100 && b.right > 100 && b.top < 100 && b.bottom > 100);
});

test('an unfolded block that does not fit cuts after a whole row; nothing of the next row shows', () => {
  // Rows end at 40, 80, 150 (a three-line city line from 80 to 150), 190; the body has room for 130 px: the cut is after the row at 80.
  assert.equal(wholeCut([40, 80, 150, 190], 130), 80);
  // The bell tower's unfolded block (2026-12-11 frame): rows end at 20, 64, 150, city line at 178; 190 px of room keeps them all.
  assert.equal(wholeCut([20, 64, 150, 178], 190), null);
  assert.equal(wholeCut([40, 80], 130), null);            // everything fits: no cut
  assert.equal(wholeCut([200], 130), null);               // not even the first row fits: the plain scroll cut stands
  assert.equal(wholeCut([40, 80, 150], 130, 36), 116);    // with a peek, the next row's start is kept (not the default)
});

test('the phone sheet: the thing is lifted clear by its screen box, zoomed out first when it is taller than the room', () => {
  // The bell tower on a 390 px phone (2026-12-11): anchor on the roof at y 65, box 27..413, sheet top 328: taller than the room.
  const tall = sheetClear({anchor: {x: 196, y: 65}, box: {left: 144, right: 248, top: 27, bottom: 413}, sheetTop: 328, top: 60});
  assert.ok(tall.zoom > 1 && tall.zoom <= 3);
  // After the zoom-out the tower is 27 % smaller, still over the sheet: lifted by its foot, so the box ends 16 px above the sheet.
  const lift = sheetClear({anchor: {x: 196, y: 200}, box: {left: 160, right: 230, top: 180, bottom: 400}, sheetTop: 328, top: 60});
  assert.equal(lift.x, 196);
  assert.equal(lift.y, 200 - (400 - 312));
  // Clear already: no move.
  assert.equal(sheetClear({anchor: {x: 196, y: 120}, box: {left: 160, right: 230, top: 100, bottom: 300}, sheetTop: 328, top: 60}), null);
  // The anchor alone was above the sheet; the old rule did not move (the box decides now).
  assert.ok(sheetClear({anchor: {x: 196, y: 150}, box: {left: 160, right: 230, top: 140, bottom: 360}, sheetTop: 328, top: 60}));
});

test('the body fades only at an edge with a row beyond it, never over a last row that is whole', () => {
  // The bell tower's unfolded block: every row inside (the scroll height ran 4 px over for marks and shadow): no fade, the city row full.
  assert.equal(edgeFade([{top: 0, bottom: 40}, {top: 42, bottom: 150}, {top: 156, bottom: 178}], 180), '');
  assert.equal(edgeFade([{top: 0, bottom: 40}, {top: 160, bottom: 220}], 180), 'bottom');
  assert.equal(edgeFade([{top: 0, bottom: 40}, {top: 181, bottom: 220}], 180, true), 'cut');
  assert.equal(edgeFade([{top: -30, bottom: 10}, {top: 160, bottom: 220}], 180), 'both');
  assert.equal(edgeFade([{top: -30, bottom: 10}, {top: 12, bottom: 170}], 180), 'top');
});

test('a plain selection never asks to move the view: with no clear place the short block takes the least cover, off the mark', () => {
  // A wide thing across the middle of an 800×600 view (the TV tower's neighbourhood at the home view is like this): nothing is clear.
  const box = {left: 60, right: 700, top: 90, bottom: 470}, anchor = {x: 380, y: 120};
  const short = placeDetails({anchor, box, size, view, reserve, state: 'short'});
  assert.equal(short.clear, false);
  assert.equal(short.nudge, false);                       // the short form never requests a camera move
  const r = {left: short.x, top: short.y, right: short.x + size.w, bottom: short.y + size.h};
  assert.ok(!(anchor.x > r.left - 8 && anchor.x < r.right + 8 && anchor.y > r.top - 8 && anchor.y < r.bottom + 8), 'not over the mark');
  assert.ok(r.left >= reserve.left && r.right <= view.width - reserve.right && r.top >= reserve.top && r.bottom <= view.height - reserve.bottom, 'on screen, off the HUD');
  // It is the least covering of the places tried: no other on-screen place off the mark covers less of the thing.
  const cover = q => Math.max(0, Math.min(q.right, box.right) - Math.max(q.left, box.left)) * Math.max(0, Math.min(q.bottom, box.bottom) - Math.max(q.top, box.top));
  const corners = [[reserve.left, reserve.top], [view.width - reserve.right - size.w, reserve.top], [reserve.left, view.height - reserve.bottom - size.h], [view.width - reserve.right - size.w, view.height - reserve.bottom - size.h]];
  for (const [x, y] of corners) assert.ok(cover(r) <= cover({left: x, top: y, right: x + size.w, bottom: y + size.h}) + 1);
  // The same view unfolded may ask for one ease; the same view folded back never does.
  assert.equal(placeDetails({anchor, box, size, view, reserve, state: 'full'}).nudge, true);
  assert.equal(placeDetails({anchor, box, size, view, reserve, state: 'short', previous: 'left'}).nudge, false);
});

test('a thing larger than the free screen leaves the short block in the top-left corner, off its mark', () => {
  const box = {left: -400, right: 1300, top: 20, bottom: 900}, anchor = {x: 500, y: 300};
  const p = placeDetails({anchor, box, size, view, reserve, state: 'short'});
  assert.equal(p.nudge, false);
  assert.equal(p.x, reserve.left);
  assert.equal(p.y, reserve.top);
});

test('with nothing clear the short block keeps its side while it stays about as good (no flip-flop)', () => {
  const box = {left: 60, right: 700, top: 90, bottom: 470}, anchor = {x: 380, y: 120};
  const first = placeDetails({anchor, box, size, view, reserve, state: 'short'});
  const moved = placeDetails({anchor: {x: 384, y: 121}, box: {...box, left: 64, right: 704}, size, view, reserve, state: 'short', previous: first.mode});
  assert.equal(moved.mode, first.mode);
});
