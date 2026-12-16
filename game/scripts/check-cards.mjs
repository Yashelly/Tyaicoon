// SPDX-License-Identifier: GPL-3.0-or-later
// Exercise the real card readers against the offline scene. No WebGL required.
// node game/scripts/check-cards.mjs <scene directory> <facts directory>
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {buildDetails} from '../src/hud/details-kinds.js';
import {createTransitLookup, clockText} from '../src/hud/transit-lookup.js';

const [sceneRoot, root] = process.argv.slice(2);
if (!root) throw new Error('Expected scene directory and cards bundle directory');
const read = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const scene = read(sceneRoot,'scene.json');
const manifest = read(root,'manifest.json');
const city = read(root,manifest.city.file);
const sources = read(root,manifest.sources.file);
const data = scene.liveTransit?.file && read(sceneRoot,scene.liveTransit.file);
const index = new Map(data?.trips.map(t=>[t[0],t]));
const lookup = data && createTransitLookup(data);
assert.ok([1, 2].includes(city.cards.version));
if (data) assert.equal(data.source.sha256, sources.gtfs.sha256);
const report = {buildings:0, platforms:0, noonBoards:0, journeys:0, lines:{}, types:{}, longLines:0,
  emptyBuildingCards:0, examples:[]};
const increment = (obj,key) => {obj[key]=(obj[key]??0)+1;};
const journey = t => data.patterns[t[4]].stops.map((id,i)=>({
  id, name:data.stops[id][0], action:{do:'visit',lon:data.stops[id][1],lat:data.stops[id][2],distance:85}, at:t[5][i*2], departure:t[5][i*2+1]
}));
const serviceDate = manifest.service_date;
function inspect(sel) {
  const model = buildDetails({...sel, city, sources, serviceDate, seconds:43200});
  if (sel.card?.ride && sel.card.clue) {
    const origin = model.lines.find(r=>r.id==='discover-from') ?? model.lines.find(r=>r.id==='discover-place');
    assert.deepEqual(origin?.action,sel.fromAction,sel.id);
    const direct = model.lines.find(r=>r.id==='discover-ride');
    assert.ok(direct?.mark && !model.short.includes(direct.id),sel.id);
    assert.deepEqual([direct.action.lon,direct.action.lat],sel.cardStop.slice(1,3),sel.id);
  }
  for (const line of [...model.lines,...model.place]) {
    if (line.action?.do !== 'visit') continue;
    assert.ok(Number.isFinite(line.action.lon) && Number.isFinite(line.action.lat),sel.id);
    if (city.cards.glosses) {
      assert.ok(line.destination?.trim(), sel.id + ' ' + line.id);
      assert.equal(line.gloss,city.cards.glosses[line.destination]);
    }
  }
  const short = [...model.lines,...model.place].filter(r=>model.short.includes(r.id));
  assert.ok(short.length<=3 && model.city===null,sel.id);
  for (const r of short) {
    assert.ok(r.text && !/\b(?:NaN|undefined|\[object Object\])\b/.test(r.text),sel.id);
    if (r.id.startsWith('discover-')) {
      assert.ok(r.mark,sel.id);
      if (r.text.length>80) {
        report.longLines++;
        if(report.examples.length<8) report.examples.push([sel.id,r.text]);
      }
    }
    increment(report.types,r.id);
  }
  if (sel.type==='building') {
    increment(report.lines,short.length);
    if (!short.length) report.emptyBuildingCards++;
  }
  return short;
}
for (const entry of Object.values(manifest.tiles)) {
  const tile = read(root,entry.file);
  for (const [id,thing] of Object.entries(tile.things)) {
    if (id.startsWith('building-') && !thing.outbuilding) {
      const card = tile.cards?.[id], street = tile.streets[thing.street?.value.key];
      const cardStop = card?.ride && data.stops[card.ride[2]];
      if (card?.ride) assert.ok(cardStop && data.stops[thing.nearest_stop.value.stop],id);
      const stop = data?.stops[thing.nearest_stop?.value.stop];
      const fromAction = stop && {do:'visit',lon:stop[1],lat:stop[2],distance:85};
      const short = inspect({id,type:'building',thing,card,street,cardStop,fromAction});
      if (card?.story) assert.ok(card.story.every((l,j)=>short.some(r=>r.id==='discover-'+j && r.text===l[1])),id);
      if (card?.clue) assert.ok(short.some(r=>r.id==='discover-clue' && r.text===card.clue),id);
      if (card?.buildingCounts) {
        const clue = short.find(r=>r.id==='discover-clue');
        assert.equal(clue.source,'Mapped buildings in the city scene',id);
        assert.equal(card.buildingCounts.length,2,id);
        assert.ok(card.compare && card.buildingCounts.every(n=>Number.isInteger(n) && n>=0),id);
        const numbers = clue.text.match(/\d+/g)?.map(Number) ?? [];
        assert.ok(card.buildingCounts.every(n=>numbers.includes(n)) && !/[{}]/.test(clue.text),id);
      }
      if (card?.groundChange != null) {
        const clue = short.find(r=>r.id==='discover-clue');
        assert.ok(card.compare && Math.abs(card.groundChange)>=10 && card.groundChange%5===0,id);
        assert.equal(clue.source,'City terrain model',id);
        assert.ok(clue.text.includes(Math.abs(card.groundChange)+' m '+(card.groundChange>0?'higher':'lower')),id);
      }
      if (card?.compare) {
        const action = short.find(r=>r.id==='discover-clue').action;
        assert.deepEqual([action.lon,action.lat],card.compare,id);
        assert.notDeepEqual(card.place.slice(1,3),card.compare,id);
      }
      report.buildings++;
    } else if (thing.stop && lookup) {
      const sid = thing.stop.value.stop;
      const transit = lookup.atStop(...data.stops[sid],43200,4,sid);
      for (const d of transit.next) assert.equal(d.platform,sid);
      const next = transit.next[0];
      const rows = inspect({id,type:'stop',thing,transit,journey:next && journey(index.get(next.tripId))});
      report.platforms++;
      if(next) {
        assert.equal(rows[0].id,'discover-due',id);
        report.noonBoards++;
      }
    }
  }
}
for (const t of index.values()) {
  const stops=journey(t);
  if(stops.length<2) continue;
  const next=stops[1];
  const live={nextStopId:next.id,nextTime:clockText(next.at),nextStop:next.name};
  const rows=inspect({id:t[0],type:'vehicle',live,journey:stops});
  assert.equal(rows[0].id,'nextStop');
  report.journeys++;
}
console.log(JSON.stringify(report,null,2));
