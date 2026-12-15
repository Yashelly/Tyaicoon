import {test} from 'node:test';
import assert from 'node:assert/strict';
import {citySources,webLink} from '../src/hud/credit-sources.js';

test('credits keep attributions and dates even for shared endpoints', () => {
  const url = 'https://example.org/map';
  const data = {sources:[
    {name:'Georeferenced features',url,attribution:'© Maker',license:'CC BY 4.0'},
    {name:'Building reference',url,terms:'Reference only'}
  ],base:{ground_imagery:{source:{name:'Air',url,map_credit:'© Aerial'}}},
  vehicleFleet:{sources:[url,'https://example.org/fleet']}};
  const groups = citySources(data,{a:{name:'Address',retrieved:'2026-12-05',url,licence:'CC BY 4.0'}});
  const map = groups.get('Map & survey data');
  assert.deepEqual(map.map(x=>x.credit),['© Maker','© Aerial']);
  assert.equal(map[0].license,'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(groups.get('Building & design references')[0].terms,'Reference only');
  assert.equal(groups.get('Addresses, stories & timetables')[0].date,'2026-12-05');
  assert.equal(groups.get('Vehicle references').length,1);
});
test('source links must use http or https and omit credentials', () => {
  for (const bad of [null,'','data:text/plain,x','javascript:void(0)','https://example:pass@example.org']) {
    assert.equal(webLink(bad),null);
  }
  assert.equal(citySources({}).size,0);
});
