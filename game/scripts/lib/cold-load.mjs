// Load milestones of one cold load (docs/MUNICIPAL.md R8), from what the page recorded (performance marks
// defined in game/src/perf.js, load steps, long tasks) and the throttling proxy's delivery log.
// page: {origin (performance.timeOrigin), marks: {name: ms | null}, steps: [{step, ms}], longTasks: [[start, ms]]}.
// bytesBefore(epochMs): wire bytes delivered up to that time.
export const COLD_LOAD_MARKS = ['scene-fetched', 'scene-parsed', 'first-frame', 'playable', 'complete-frame', 'scene-ready'];

export function coldLoadMoments(page, bytesBefore) {
  const marks = page.marks ?? {};
  const round = value => value === null || value === undefined ? null : Math.round(value);
  // Viewers built before the playable mark (2026-12-05) recorded only the game view's 'Playable' load step.
  const playable = marks.playable ?? page.steps?.find(step => step.step === 'Playable')?.ms ?? null;
  const firstFrame = marks['first-frame'] ?? null;
  const ready = marks['scene-ready'] ?? null;
  const bytesAt = ms => ms === null ? null : bytesBefore(page.origin + ms);
  const afterPlayable = playable === null || ready === null ? []
    : (page.longTasks ?? []).filter(([start]) => start >= playable && start <= ready);
  return {
    first_frame_ms: round(firstFrame),
    playable_ms: round(playable),
    complete_frame_ms: round(marks['complete-frame']),
    scene_ready_ms: round(ready),
    bytes_before_first_frame: bytesAt(firstFrame),
    bytes_before_playable: bytesAt(playable),
    bytes_before_scene_ready: bytesAt(ready),
    // Main-thread long tasks that started between playable and scene-ready: [start ms, duration ms].
    long_tasks_after_playable: afterPlayable.map(([start, duration]) => [Math.round(start), Math.round(duration)]),
    long_tasks_after_playable_over_50: afterPlayable.filter(([, duration]) => duration > 50).length,
  };
}
