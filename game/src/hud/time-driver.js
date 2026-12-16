// Moves the city's clock toward a wanted minute without rebuilding the lighting more than once per frame.
//
// The thumb under the finger is the interface's own state and moves at once; the city follows it. Each frame
// the shown time eases toward the target (a glide when a quick moment is chosen), is rounded to a whole minute,
// and `apply(minute)` runs only when that minute changed and at most once. A step is priced by what it costs the
// frames: `apply` itself is cheap, but the shadows it invalidates are drawn in the frame that follows (about 20 ms at
// the home view of the whole city), so the price is also read from how much longer than a normal frame the frame
// after a step took. Steps then start no closer together than that price divided by `budgetShare`, so the frames
// between them stay free for the thumb and the camera; the glide shows fewer, larger steps instead of a stall. No
// frame is requested while the shown time equals the target. `show(minute)` is told every minute the shown time
// passes (the readout), whether or not that step was applied.

const NORMAL_FRAME_MS = 16.7;
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function createTimeDriver({apply, show = () => {}, now = () => performance.now(),
  request = callback => requestAnimationFrame(callback), cancel = id => cancelAnimationFrame(id),
  tau = 70, budgetShare = 0.5}) {
  let shown = null, target = null, applied = null, shownMinute = null, glide = null, id = 0, last = null, lastStart = -Infinity, watch = 0, longest = 0;
  const stats = {steps: 0, skipped: 0, costMs: 0, worstMs: 0, frames: 0};
  let direct = false;
  let averageCost = 0, frameCost = 0;

  const clamp = minutes => Math.min(1439, Math.max(0, minutes));
  const schedule = () => { if (!id) id = request(frame); };

  function frame(time) {
    id = 0;
    const dt = last == null ? 16 : Math.min(100, Math.max(1, time - last));
    last = time;
    // The two frames after a step: the shadows it invalidates are drawn in the next frame's callbacks, so the delay
    // shows in the interval after that one.
    if (watch > 0) {
      longest = Math.max(longest, dt - NORMAL_FRAME_MS);
      if (--watch === 0) {
        frameCost = frameCost ? frameCost * 0.6 + Math.max(0, longest) * 0.4 : Math.max(0, longest);
        longest = 0;
      }
    }
    stats.frames++;
    if (glide && glide.start == null) glide.start = time;
    if (glide) {
      const progress = Math.min(1, (time - glide.start) / glide.duration);
      shown = glide.from + (glide.to - glide.from) * ease(progress);
      if (progress >= 1) { shown = glide.to; glide = null; }
    } else if (shown !== target) {
      shown += (target - shown) * (1 - Math.exp(-dt / tau));
      if (Math.abs(target - shown) < 0.45) shown = target;
    }
    const minute = Math.round(shown);
    if (minute !== shownMinute) { shownMinute = minute; show(minute); }
    if (minute !== applied) {
      const gap = Math.max(averageCost, frameCost) / budgetShare;
      if (time - lastStart >= gap || shown === target && !glide && !direct) {
        const started = now();
        apply(minute);
        const cost = now() - started;
        applied = minute;
        lastStart = time;
        watch = 2;
        longest = 0;
        stats.steps++;
        stats.costMs += cost;
        stats.worstMs = Math.max(stats.worstMs, cost);
        averageCost = averageCost ? averageCost * 0.7 + cost * 0.3 : cost;
      } else stats.skipped++;
    }
    if (glide || shown !== target || minute !== applied) schedule();
    else last = null;
  }

  return {
    // The clock moved by itself (it runs unless the player set the time): follow without applying.
    sync(minutes) {
      if (glide || shown !== target || id) return;
      shown = target = clamp(minutes);
      applied = shownMinute = Math.round(shown);
    },
    setTarget(minutes, options = {}) {
      direct = Boolean(options.direct);
      glide = null;
      target = clamp(minutes);
      if (direct || shown == null) shown = target;
      schedule();
    },
    glideTo(minutes, duration = 900) {
      direct = false;
      const to = clamp(minutes);
      if (shown == null) shown = to;
      glide = {from: shown, to, start: null, duration};
      target = to;
      schedule();
    },
    // Stop wherever the driver is and take `minutes` as both the shown and the applied time, without applying it (the
    // caller has just set the clock itself).
    halt(minutes) {
      direct = false;
      glide = null;
      if (id) { cancel(id); id = 0; }
      last = null;
      shown = target = clamp(minutes);
      applied = shownMinute = Math.round(shown);
    },
    // Jump (reduced motion, tests): applies at once.
    jump(minutes) {
      direct = false;
      glide = null;
      shown = target = clamp(minutes);
      if (id) { cancel(id); id = 0; }
      if (Math.round(shown) !== shownMinute) { shownMinute = Math.round(shown); show(shownMinute); }
      if (Math.round(shown) !== applied) { applied = Math.round(shown); apply(applied); }
    },
    get target() { return target; },
    get shown() { return shown; },
    get busy() { return Boolean(glide) || shown !== target || id !== 0; },
    stats: () => ({...stats, averageMs: stats.steps ? stats.costMs / stats.steps : 0, frameCostMs: frameCost}),
  };
}
