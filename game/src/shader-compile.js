// Older Chromium GPU processes can still query link status after deleting a program with a
// pending completion query. Keep the GL handle alive until the query completes, even after
// Three.js has removed its wrapper from the material and program caches.
function deferPendingProgramDeletion(gl) {
  if (!gl.getExtension) return;
  const extensionName = 'KHR_parallel_shader_compile';
  let parallel = gl.getExtension(extensionName);

  const deleteProgram = gl.deleteProgram.bind(gl);
  const awaitingLink = new Set();
  // Once a compile wait has timed out (installShaderCompile), the completion status is not trusted any more:
  // Safari after a GPU process restart never reports it, and programs waiting for it were never deleted.
  const linkComplete = program => gl.completionStalled || gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR);
  let timer = null;

  function releaseCompletedPrograms() {
    timer = null;
    if (gl.isContextLost()) {
      awaitingLink.clear();
      return;
    }
    for (const program of awaitingLink) {
      if (!linkComplete(program)) continue;
      awaitingLink.delete(program);
      deleteProgram(program);
    }
    if (awaitingLink.size) timer = setTimeout(releaseCompletedPrograms, 10);
  }

  gl.canvas.addEventListener('webglcontextlost', () => {
    clearTimeout(timer);
    timer = null;
    awaitingLink.clear();
    parallel = null;
  });
  gl.canvas.addEventListener('webglcontextrestored', () => {
    parallel = gl.getExtension(extensionName);
  });
  gl.deleteProgram = program => {
    if (awaitingLink.has(program)) return;
    if (!parallel || !program || gl.isContextLost() || linkComplete(program)) {
      deleteProgram(program);
      return;
    }
    awaitingLink.add(program);
    timer ??= setTimeout(releaseCompletedPrograms, 10);
  };
}

// Unlike Three.js r180's compileAsync, wait for the programs captured at compile time. A tile may
// dispose its materials or switch to fade variants between polls, and a context restore replaces
// the entire program cache. A timeout ends the polling as well as the wait.
// After the first timeout every later compileAsync returns as soon as the programs are created: a program that never
// reported stayed "not ready" for every tile that used it, so each new tile waited the full timeout twice (own
// programs and fade twins) and a moving phone showed base boxes almost everywhere (REPORT.md section 26). Its
// first draw links it instead (a stall, not a hang).
export function installShaderCompile(renderer, {waitMs = Infinity, onTimeout = () => {}, templateVariants} = {}) {
  const gl = renderer.getContext();
  deferPendingProgramDeletion(gl);
  gl.canvas?.addEventListener?.('webglcontextrestored', () => { gl.completionStalled = false; });
  renderer.compileAsync = async (scene, camera, targetScene, isCurrent = () => true) => {
    if (gl.isContextLost() || !isCurrent()) return scene;
    // A template scene compiled against the live lights can need more than
    // one material per mesh. Keep those variants in the same completion wait.
    const source = templateVariants && scene.isScene && targetScene && scene !== targetScene
      ? templateVariants(scene) : scene;
    if (gl.completionStalled) {
      renderer.compile(source, camera, targetScene);
      return scene;
    }
    const cache = renderer.info.programs;
    const programs = new Set();
    const deadline = performance.now() + waitMs;
    for (const material of renderer.compile(source, camera, targetScene)) {
      for (const program of renderer.properties.get(material).programs?.values() ?? []) programs.add(program);
    }
    while (programs.size && renderer.info.programs === cache && !gl.isContextLost() && isCurrent()) {
      for (const program of programs) {
        if (!program.program || program.isReady()) programs.delete(program);
      }
      if (!programs.size) break;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        gl.completionStalled = true;
        onTimeout();
        break;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(10, remaining)));
    }
    return scene;
  };
}
