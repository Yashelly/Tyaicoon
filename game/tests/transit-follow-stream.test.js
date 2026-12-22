import test from 'node:test';
import assert from 'node:assert/strict';
import {followStream} from '../src/transit-follow-stream.js';

function setup(options = {}) {
  const requests = [];
  let speed = 1, closed = 0;
  const port = {postMessage: value => requests.push(value), close: () => closed++};
  const stream = followStream(port, {}, () => speed, options);
  const reply = k => port.onmessage({data: {a:{t:k,rows:[]}, b:{t:k+1,rows:[]}}});
  return {port, requests, stream, reply, rate: n => speed = n, closes: () => closed};
}

test('one timetable request per second across camera draws, including the next second', () => {
  const {stream, requests, reply} = setup();
  for (let i=0; i<10; i++) assert.equal(stream.read(15), null);
  assert.deepEqual(requests,[15]);
  reply(15);
  const first = stream.read(15);
  assert.equal(first.a.t,15);
  reply(16);
  assert.equal(stream.read(15),first);
  assert.deepEqual(requests,[15,16]);
  assert.equal(stream.read(16).a.t,16);
  assert.deepEqual(requests,[15,16,17]);
});

test('returning to the paused second discards a late seek before resuming', () => {
  const {stream, requests, reply, rate} = setup();
  rate(0);
  stream.read(1);
  reply(1);
  const first = stream.read(1);
  assert.equal(stream.read(99),null);
  assert.equal(stream.read(1),first);
  reply(99);
  rate(1);
  assert.equal(stream.read(1),first);
  assert.equal(stream.stats.discarded,1);
  assert.deepEqual(requests,[1,99,2]);
});

test('a late response cannot extend the wait indefinitely', t => {
  let now = 0;
  t.mock.method(performance,'now',()=>now);
  const {stream, requests, reply, closes} = setup({timeout:3000});
  for (let k=0; k<3; k++) {
    assert.equal(stream.read(k),null);
    now+=1050;
    reply(k);
  }
  assert.equal(stream.read(3),undefined);
  assert.equal(stream.stats.fallback,'timeout');
  assert.equal(closes(),1);
  assert.deepEqual(requests,[0,1,2,null]);
});

test('route warming yields between display ticks and stops once a pair is ready', t => {
  let now = 0;
  t.mock.method(performance,'now',()=>now);
  const calls = [], port = {postMessage() {}, terminate() {}};
  const index = {
    data: {patterns: [{shape: 'west'}]},
    active: () => [1,2,3].map(id => [id,0,0,0,0]),
    state: trip => ({shape: [trip[0]]}),
  };
  const lanes = {pathFor(id,shape) { calls.push([id,shape[0]]); now += 2; }};
  const stream = followStream(port,index,()=>1,{lanes});
  assert.equal(stream.read(4),null);
  assert.deepEqual(calls,[['west',1]]);
  assert.equal(stream.read(4),null);
  port.onmessage({data:{a:{t:4,rows:[]},b:{t:5,rows:[]}}});
  assert.equal(stream.read(4).a.t,4);
  assert.deepEqual(calls,[['west',1],['west',2]]);
});

test('a failed dedicated worker terminates once and releases its listeners', () => {
  let terminated = 0;
  const port = {postMessage() {}, terminate() { terminated++; }};
  const stream = followStream(port,{},()=>1);
  assert.equal(stream.read(6),null);
  port.onerror();
  assert.equal(stream.read(6),undefined);
  stream.close('disposed');
  assert.equal(stream.stats.fallback,'worker failure');
  assert.equal(terminated,1);
  assert.equal(port.onmessage,null);
});

test('a silent worker, malformed pair or accelerated clock hands control back to the local replay', t => {
  let now = 0;
  t.mock.method(performance,'now',()=>now);
  for (const reason of ['timeout','invalid timetable response','accelerated playback','message error']) {
    const {stream, port, requests, rate, reply, closes} = setup({timeout:100});
    stream.read(90);
    if(reason==='timeout') now+=110;
    if(reason==='invalid timetable response') reply(12);
    if(reason==='accelerated playback') rate(60);
    if(reason==='message error') port.onmessageerror();
    assert.equal(stream.read(90),undefined);
    assert.equal(stream.stats.fallback,reason);
    stream.close('disposed');
    assert.equal(closes(),1);
    assert.deepEqual(requests,[90,null]);
  }
});
