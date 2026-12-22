import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {installShaderCompile} from '../src/shader-compile.js';
import * as THREE from 'three';
import {treeFadeVariants} from '../src/warmup.js';
import {addDitherFade} from '../src/tree-impostors.js';
import {fadePartner} from '../src/hlod-fade.js';

function setup() {
  const scene = {};
  const material = {};
  const properties = new Map();
  const renderer = {
    info: {programs: []}, properties,
    getContext: () => ({isContextLost: () => false}),
    compile: () => new Set([material]),
  };
  const programs = new Map();
  properties.set(material, {programs});
  return {renderer, scene, material, programs};
}

test('new tree levels wait for their tile fade programs before switching to the atlas', async () => {
  const {renderer} = setup();
  const templates = new THREE.Scene(), target = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const tree = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 1);
  tree.setColorAt(0, new THREE.Color());
  tree.receiveShadow = true;
  const base = tree.material;
  addDitherFade(base);
  const twin = fadePartner(base);
  const ordinary = new THREE.Mesh(tree.geometry, new THREE.MeshBasicMaterial());
  const light = new THREE.DirectionalLight();
  templates.add(tree, ordinary, light);
  let polls = 0, calls = 0;
  renderer.compile = (source, view, lights) => {
    calls++;
    assert.equal(view, camera);
    assert.equal(lights, target);
    const objects = [], visible = [];
    source.traverse(o => objects.push(o));
    source.traverseVisible(o => visible.push(o));
    assert.ok(visible.includes(light));
    assert.ok(objects.includes(ordinary));
    const proxy = objects.find(o => o.isInstancedMesh);
    assert.equal(proxy.geometry, tree.geometry);
    assert.equal(proxy.instanceColor, tree.instanceColor);
    assert.equal(proxy.receiveShadow, true);
    assert.deepEqual(proxy.material, [base, twin]);
    assert.equal(tree.material, base);
    const pending = {program: {}, isReady: () => ++polls >= 2};
    renderer.properties.set(twin, {programs: new Map([['fade', pending]])});
    renderer.properties.set(base, {});
    return new Set(proxy.material);
  };
  installShaderCompile(renderer, {templateVariants: treeFadeVariants});
  const waiting = renderer.compileAsync(templates, camera, target);
  assert.equal(polls, 1);
  assert.equal(await waiting, templates);
  assert.equal(polls, 2);
  assert.equal(calls, 1);
  assert.equal(tree.material, base);
});

test('atlas baking, ordinary scene compiles and pre-expanded tile collections keep their inputs', async () => {
  const {renderer} = setup();
  const scene = new THREE.Scene(), collection = {traverse() {}};
  const compiled = [];
  renderer.compile = source => { compiled.push(source); return new Set(); };
  installShaderCompile(renderer, {templateVariants: () => assert.fail('Unexpected expansion')});
  await renderer.compileAsync(scene, null);
  await renderer.compileAsync(scene, null, scene);
  await renderer.compileAsync(collection, null, scene);
  assert.deepEqual(compiled, [scene, scene, collection]);
});

test('evicted materials and deleted programs leave an in-flight compile without a stale GL query', async () => {
  const {renderer, scene, material, programs} = setup();
  let polls = 0;
  const program = {program: {}, isReady: () => { polls++; return false; }};
  programs.set('original', program);
  installShaderCompile(renderer, {onTimeout: () => assert.fail('Eviction should end the wait')});
  const waiting = renderer.compileAsync(scene);
  renderer.properties.delete(material);
  program.program = undefined;
  assert.equal(await waiting, scene);
  assert.equal(polls, 1);
});

test('context replacement or tile eviction releases pending live programs', async () => {
  for (const replaceCache of [true, false]) {
    const {renderer, scene, programs} = setup();
    let polls = 0, current = true;
    programs.set('shared', {program: {}, isReady: () => { polls++; return false; }});
    installShaderCompile(renderer, {onTimeout: () => assert.fail('Cancellation should end the wait')});
    const waiting = renderer.compileAsync(scene, null, null, () => current);
    if (replaceCache) renderer.info.programs = [];
    else current = false;
    assert.equal(await waiting, scene);
    assert.equal(polls, 1);
  }
});

test('a shader timeout ends polling even when the program remains alive', async () => {
  const {renderer, scene, programs} = setup();
  let polls = 0, timeouts = 0;
  programs.set('never ready', {program: {}, isReady: () => { polls++; return false; }});
  installShaderCompile(renderer, {waitMs: 15, onTimeout: () => { timeouts++; }});
  assert.equal(await renderer.compileAsync(scene), scene);
  const pollsAtTimeout = polls;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(pollsAtTimeout >= 1);
  assert.equal(timeouts, 1);
  assert.equal(polls, pollsAtTimeout);
});

test('a compile waits for captured program variants even when the material switches', async () => {
  const {renderer, scene, programs} = setup();
  let polls = 0;
  programs.set('original', {program: {}, isReady: () => ++polls === 2});
  programs.set('fade', {program: {}, isReady: () => true});
  installShaderCompile(renderer);
  const waiting = renderer.compileAsync(scene);
  programs.set('original', {program: {}, isReady: () => assert.fail('A later compile replaced the program')});
  assert.equal(await waiting, scene);
  assert.equal(polls, 2);
});


test('linked GPU programs are deleted immediately and linking programs wait for completion', {timeout: 1000}, async () => {
  const {renderer} = setup();
  const ready = {};
  const pending = {};
  const status = new Map([[ready, true], [pending, false]]);
  const deleted = [];
  let released;
  const release = new Promise(resolve => { released = resolve; });
  const gl = {
    canvas: new EventTarget(),
    isContextLost: () => false,
    getExtension: () => ({COMPLETION_STATUS_KHR: 0x91B1}),
    getProgramParameter: (program, param) => {
      assert.equal(param, 0x91B1);
      assert.ok(!deleted.includes(program));
      return status.get(program);
    },
    deleteProgram(program) {
      deleted.push(program);
      if (program === pending) released();
    },
  };
  renderer.getContext = () => gl;
  installShaderCompile(renderer);
  gl.deleteProgram(pending);
  gl.deleteProgram(pending);
  gl.deleteProgram(ready);
  assert.deepEqual(deleted, [ready]);
  status.set(pending, true);
  await release;
  assert.deepEqual(deleted, [ready, pending]);
});

test('context loss drops old handles and restored contexts without the extension delete normally', async () => {
  const {renderer} = setup();
  const oldProgram = {}, newProgram = {};
  const deleted = [];
  let restored = false;
  let checks = 0;
  const gl = {
    canvas: new EventTarget(),
    isContextLost: () => false,
    getExtension: () => restored ? null : {COMPLETION_STATUS_KHR: 0x91B1},
    getProgramParameter: program => {
      assert.equal(program, oldProgram);
      checks++;
      return false;
    },
    deleteProgram: program => deleted.push(program),
  };
  renderer.getContext = () => gl;
  installShaderCompile(renderer);
  gl.deleteProgram(oldProgram);
  gl.canvas.dispatchEvent(new Event('webglcontextlost'));
  restored = true;
  gl.canvas.dispatchEvent(new Event('webglcontextrestored'));
  gl.deleteProgram(newProgram);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(deleted, [newProgram]);
  assert.equal(checks, 1);
});

// Safari after a GPU process restart never reports programs as linked. A program that timed out once stayed
// "not ready" for every later tile, so each tile waited the whole timeout again (REPORT.md section 26).
test('after one shader timeout, later compiles do not wait for completion again', async () => {
  const {renderer, scene, programs} = setup();
  let timeouts = 0;
  programs.set('never ready', {program: {}, isReady: () => false});
  installShaderCompile(renderer, {waitMs: 40, onTimeout: () => { timeouts++; }});
  await renderer.compileAsync(scene);
  assert.equal(timeouts, 1);
  const started = performance.now();
  assert.equal(await renderer.compileAsync(scene), scene);
  assert.ok(performance.now() - started < 20, 'the second compile should not wait out the timeout');
  assert.equal(timeouts, 1);
});
