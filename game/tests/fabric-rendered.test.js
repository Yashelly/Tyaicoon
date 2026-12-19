import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import {appendOrdinaryBuilding, bayWidths, ordinaryBuilding} from '../src/building-fabric.js';
import {facadeName, fabricLayers, factRows, familyNames, paintFacade, palettes, renderedAccent, wallOf} from '../src/fabric-materials.js';

const path = coords => coords.map(([x, y]) => new THREE.Vector2(x, y));
const rect = (length = 24, depth = 16) => new THREE.Shape(path([[0, 0], [length, 0], [length, depth], [0, depth]]));
const court = () => {
  const shape = rect();
  shape.holes.push(new THREE.Path(path([[6, 4], [6, 12], [18, 12], [18, 4]])));
  return shape;
};
const build = (family, roof, height, floors, shape = rect(), extra = {}, options = {}, properties = {}) => {
  const out = {positions: [], uvs: [], colors: []};
  const feature = {id: 'f-' + family, properties: {height_m: height, floors, fabric: {family, roof, ...extra}, ...properties}};
  return {out, part: appendOrdinaryBuilding(feature, shape, 2, () => 1.5, out, [0, 0], options)};
};
const hasColor = (out, color) => {
  for (let i = 0; i < out.colors.length; i += 3) {
    if (Math.abs(out.colors[i] - color.r) + Math.abs(out.colors[i + 1] - color.g) + Math.abs(out.colors[i + 2] - color.b) < 1e-6) return true;
  }
  return false;
};
const hsl = hex => new THREE.Color(hex).getHSL({}, THREE.SRGBColorSpace);

function recorder() {
  const rects = [];
  return {rects, ctx: {
    fillStyle: '', fillRect(x, y, w, h) { rects.push({x, y, w, h, style: this.fillStyle}); },
    createLinearGradient: () => ({addColorStop() {}}),
  }};
}

test('the rendered family is wired: name, palette, bay width, one wall range', () => {
  assert.equal(familyNames.rendered, 'Rendered apartment block');
  assert.equal(palettes.rendered.length, 5);
  assert.ok(bayWidths.rendered > 0);
  assert.equal(facadeName({family: 'rendered'}), 'Rendered apartment block');
  assert.equal(facadeName({family: 'rendered', label: 'Renovated block'}), 'Renovated block');
  assert.equal(wallOf('rendered', 7, undefined), palettes.rendered[2]);
  assert.equal(wallOf('rendered', 7, '#a1b2c3'), '#a1b2c3');
  for (const roof of ['flat', 'gabled', 'hipped']) {
    const {part} = build('rendered', roof, 14, 4);
    assert.equal(part.family, 'rendered');
    assert.equal(part.groundEnd, part.wallEnd, 'one wall texture, no ground floor split');
    assert.ok(part.start < part.wallEnd && part.wallEnd < part.end);
  }
});

test('the rendered palette is the harness palette and every colour is a light pastel', () => {
  const source = readFileSync(new URL('../../harness/city_classify.py', import.meta.url), 'utf8');
  const block = /WALL_PALETTES = \{([\s\S]*?)\n\}/.exec(source)[1];
  const line = /"rendered": \[([^\]]*)\]/.exec(block);
  assert.ok(line, 'rendered is in WALL_PALETTES');
  assert.deepEqual([...line[1].matchAll(/"(#[0-9a-f]{6})"/g)].map(m => m[1]), palettes.rendered);
  for (const color of palettes.rendered) {
    const {l, s} = hsl(color);
    assert.ok(l >= 0.75 && s <= 0.6, `${color} is light and soft`);
    assert.ok(!palettes.panel.includes(color) && !palettes.plaster.includes(color), `${color} is not a panel or plaster colour`);
  }
});

test('the accent is a darker shade of the wall colour with its hue', () => {
  for (const wall of [...palettes.rendered, '#ffffff', '#a1b2c3', 'red']) {
    const accent = renderedAccent(wall);
    assert.match(accent, /^#[0-9a-f]{6}$/);
    const a = hsl(accent), w = hsl(wall);
    assert.ok(a.l < w.l + 1e-9 && a.l >= 0.2, `${wall} -> ${accent}`);
    if (w.s > 0.1 && w.l > 0.5) {
      assert.ok(w.l - a.l > 0.15, `${wall} -> ${accent} is clearly darker`);
      assert.ok(Math.abs(a.h - w.h) < 0.02 || Math.abs(Math.abs(a.h - w.h) - 1) < 0.02, `${wall} -> ${accent} keeps the hue`);
    }
  }
});

test('a rendered block builds under every roof and storey count and stays inside its height envelope', () => {
  for (const shape of [rect, court]) for (const roof of ['flat', 'gabled', 'hipped']) for (const [height, floors] of [[3, 1], [9, 3], [15, undefined], [27, 9], [40, undefined]]) {
    const {out, part} = build('rendered', roof, height, floors, shape());
    const at = `${shape.name} ${roof} ${height} m`;
    assert.equal(out.uvs.length / 2, out.positions.length / 3, at);
    assert.ok([...out.positions, ...out.uvs, ...out.colors].every(Number.isFinite), at);
    const ys = out.positions.filter((_, i) => i % 3 === 1);
    assert.ok(Math.abs(Math.min(...ys) - 1.35) < 1e-5 && Math.max(...ys) <= 2 + height + 1e-5, at);
    const v = out.uvs.filter((_, i) => i % 2 === 1).slice(part.start, part.wallEnd);
    assert.equal(Math.min(...v), 0, at);
    if (floors) assert.equal(Math.max(...v), floors, at);
  }
});

test('the parapet and plinth carry the accent, a flat roof gets a parapet and a roof plant like the panel block', () => {
  const wall = '#c4d1da', accent = new THREE.Color(renderedAccent(wall));
  const {out} = build('rendered', 'flat', 15, 5, rect(), {wall_color: wall});
  assert.ok(hasColor(out, accent), 'accent trim');
  assert.ok(hasColor(out, accent.clone().multiplyScalar(.8)), 'accent plinth');
  const ys = family => build(family, 'flat', 15, 5).out.positions.filter((_, i) => i % 3 === 1);
  const parapet = ys('rendered').filter(y => y > 15.2 && y < 16.8);
  assert.ok(parapet.length > 0);
  const top = (family, height = 15) => Math.max(...build(family, 'flat', height, 5).out.positions.filter((_, i) => i % 3 === 1));
  assert.ok(Math.abs(top('rendered') - 17) < 1e-5, 'the roof plant stays inside the height');
  const eave = family => {
    const {out, part} = build(family, 'flat', 15, 5);
    return Math.max(...out.positions.filter((_, i) => i % 3 === 1).slice(part.start, part.wallEnd));
  };
  assert.ok(eave('rendered') < eave('panel') - 0.2, 'a deeper parapet than the panel block');
  assert.ok(build('rendered', 'flat', 15, 5).part.end > build('rendered', 'flat', 5, 2).part.end - 1, 'plant on a tall block');
});

test('fabric.wall_color is the wall of a rendered block, loses to a mapped colour, and the layer follows it', () => {
  const wallColor = (finish, extra) => build('rendered', 'flat', 12, 4, rect(), extra, {}, {finish}).part.wallColor;
  assert.equal(wallColor(undefined, {wall_color: '#a1b2c3'}), '#a1b2c3');
  assert.equal(wallColor({wall_color: 'red'}, {wall_color: '#a1b2c3'}), 'red');
  assert.equal(wallColor({wall_color: 'nope'}, {wall_color: '#a1b2c3'}), '#a1b2c3');
  assert.equal(wallColor(undefined, {}), undefined);
  const accentOf = extra => {
    const {out} = build('rendered', 'flat', 12, 4, rect(), extra);
    return hasColor(out, new THREE.Color(renderedAccent(extra.wall_color)));
  };
  assert.ok(accentOf({wall_color: '#a1b2c3'}));
  assert.ok(accentOf({wall_color: '#ead9a8'}));
  const mesh = ordinaryBuilding({id: 'w', properties: {height_m: 12, fabric: {family: 'rendered', roof: 'flat', wall_color: '#a1b2c3'}}}, rect(), 2, () => 1.5, (...args) => args);
  assert.equal(mesh.material[3], '#a1b2c3');
  assert.equal(mesh.userData.feature.id, 'w');
});

test('a far rendered wall is one quad per wall to the eave, like every other family', () => {
  const {part, out} = build('rendered', 'flat', 24, 8, rect(), {}, {dropBelow: 1, roofGrid: 4});
  assert.equal(part.groundEnd, part.wallEnd);
  assert.equal(part.wallEnd - part.start, 24);
  assert.ok(out.positions.every(Number.isFinite));
});

test('a rendered block takes one facade layer per wall colour and one shared roof layer: no extra material or draw', () => {
  const fabric = fabricLayers();
  const colors = [undefined, '#101010', '#202020'];
  for (let seed = 0; seed < 5; seed++) fabric.layers('rendered', seed, 'felt', undefined);
  for (const color of colors.slice(1)) fabric.layers('rendered', 1, 'felt', color);
  fabric.layers('rendered', 1, 'felt', colors[1]);
  fabric.layers('panel', 1, 'felt', undefined);
  const {facades, roofs} = fabric.table();
  assert.equal(facades.filter(([family]) => family === 'rendered').length, palettes.rendered.length + 2);
  assert.equal(facades.length, palettes.rendered.length + 2 + 1);
  assert.equal(roofs.length, 1);
  assert.equal(fabric.layers('rendered', 1, 'felt', undefined).length, 2, 'wall and roof only, no upper layer');
});

test('the rendered texture is smooth: no panel joints or courses, windows regular, the accent panel in bay 3 only', () => {
  const wall = '#cfdcc6', accent = renderedAccent(wall);
  const lit = recorder(), dark = recorder();
  paintFacade('rendered', wall)(lit.ctx);
  paintFacade('rendered', wall, true)(dark.ctx);
  for (const {x, y, w, h} of lit.rects) assert.ok(x >= 0 && y >= 0 && x + w <= 384 && y + h <= 128 && w > 0 && h > 0, `${x} ${y} ${w} ${h}`);
  assert.equal(lit.rects.filter(r => r.w === 384 && r.h < 12).length, 0, 'no full-width course lines');
  assert.equal(lit.rects.filter(r => r.h === 128 && r.w <= 2).length, 0, 'no panel joints');
  const panels = lit.rects.filter(r => r.style === accent);
  assert.equal(panels.length, 1);
  assert.ok(panels[0].x >= 256 && panels[0].x + panels[0].w <= 384 && panels[0].h === 128, 'a full-height panel in the third bay');
  assert.equal(lit.rects.length, dark.rects.length);
  const glass = dark.rects.filter(r => r.style === '#fff');
  assert.equal(glass.length, 3, 'two windows and one glazed balcony');
  assert.equal(glass.length, lit.rects.filter(r => typeof r.style !== 'string').length);
  assert.ok(glass.every(r => r.y >= 20 && r.y + r.h <= 108), 'glass stays clear of the floor lines, so storeys do not run together');
  assert.equal(dark.rects[0].style, '#000');
  assert.equal(glass.filter(r => r.x >= 256).length, 1);
});

test('the rendered wall does not read as the panel or the plastered block', () => {
  const draw = family => {
    const {rects, ctx} = recorder();
    paintFacade(family, '#cfdcc6')(ctx);
    return rects;
  };
  assert.ok(draw('panel').some(r => r.h === 128 && r.w <= 2), 'the panel block has joints');
  assert.ok(draw('plaster').every(r => r.w === 384 || r.w < 112 || r.h < 128), 'the plastered block has no full-height colour panel');
  assert.ok(draw('rendered').some(r => r.w >= 112 && r.w < 384 && r.h === 128), 'the rendered block has accent panels');
});

test('card rows: Built and Renovated from the supplied facts, the year and null-safe', () => {
  const rows = properties => factRows(properties).map(([label, text]) => `${label}: ${text}`);
  const facts = {
    wall: {value: 'panel', status: 'Observed', source: 'register'},
    renovated: {value: true, status: 'Estimated', source: 'register'},
    year_built: {value: 1975, status: 'Observed', source: 'register'},
    renovated_year: {value: 2016, status: 'Derived', source: 'register'},
  };
  assert.deepEqual(rows({fabric: {facts}}), ['Built: 1975 (Observed)', 'Renovated: 2016 (Derived)']);
  assert.deepEqual(rows({fabric: {facts: {...facts, renovated_year: undefined}}}), ['Built: 1975 (Observed)', 'Renovated: yes (Estimated)']);
  assert.deepEqual(rows({fabric: {facts: {renovated: {value: false, status: 'Observed'}}}}), ['Renovated: no (Observed)']);
  assert.deepEqual(rows({fabric: {facts: {renovated: {value: true}}}}), ['Renovated: yes']);
  assert.deepEqual(rows({year_built: 1962, fabric: {}}), ['Built: 1962']);
  assert.deepEqual(rows({year_built: 1962, year_built_status: 'Observed', fabric: {}}), ['Built: 1962 (Observed)']);
  assert.deepEqual(rows({year_built: 1962, fabric: {facts: {year_built: {value: 1970, status: 'Estimated'}}}}), ['Built: 1970 (Estimated)']);
  assert.deepEqual(rows({fabric: {facts: {year_built: {value: '1988', status: 'Derived'}}}}), ['Built: 1988 (Derived)']);
});

test('card rows tolerate missing, partial and malformed facts', () => {
  for (const properties of [undefined, null, {}, {fabric: null}, {fabric: {}}, {fabric: {facts: null}}, {fabric: {facts: 'oops'}},
    {fabric: {facts: {}}}, {fabric: {facts: {year_built: null, renovated: null, renovated_year: null}}},
    {fabric: {facts: {year_built: {}, renovated: {}, renovated_year: {}}}},
    {fabric: {facts: {year_built: {value: 'unknown', status: 7}, renovated: {value: 'maybe'}, renovated_year: {value: NaN}}}},
    {fabric: {facts: {wall: {value: 'panel'}}}}, {year_built: 'n/a'}, {year_built: null}]) {
    assert.deepEqual(factRows(properties), [], JSON.stringify(properties));
  }
  assert.deepEqual(factRows({fabric: {facts: {year_built: {value: 1990}}}}), [['Built', '1990']]);
});

test('the selection card and the host page use the facts rows without requiring any optional element', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /import \{facadeName, factRows\} from '\.\/fabric-materials\.js'/);
  assert.match(main, /for \(const \[label, value\] of factRows\(properties\)\) row\(label, value\)/);
  assert.match(main, /element\(id\)\?\.addEventListener/, 'a host page without the evidence control still loads');
});
