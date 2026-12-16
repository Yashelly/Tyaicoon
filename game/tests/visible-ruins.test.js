// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {dormantFacadeTint} from '../src/visible-ruins.js';
import {buildDetails} from '../src/hud/details-kinds.js';

test('ordinary buildings keep their finish unless a dormant treatment was reviewed', () => {
  assert.equal(dormantFacadeTint({}),0xffffff);
  assert.notEqual(dormantFacadeTint({vacant_treatment:'dormant'}),0xffffff);
});

test('mural authorship is visible and a secure reference can be followed', () => {
  const mural={artist:'Alder Studio',year:2026,sources:['map','https://example.org/street-art']};
  const get=()=>buildDetails({type:'building',title:'Quay',record:{properties:{wall_art_record:mural}}});
  assert.match(get().stories[0].text,/Alder Studio \(2026\)/);
  assert.equal(get().links[0].url,mural.sources[1]);
  mural.sources[1]='javascript:void(0)';
  assert.equal(get().links.length,0);
});
