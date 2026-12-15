// Each control is learned separately. A reload in the same visit keeps unfinished hints.
const STORAGE = 'entry-hint-seen';

function steps(touch) {
  return touch
    ? {move:'Drag', zoom:'Pinch to zoom', select:'Tap an object'}
    : {move:'Drag to look around', zoom:'scroll to zoom', select:'Click an object'};
}

export function hintText({touch}) {
  return Object.values(steps(touch)).join(' · ');
}

export function installEntryHint({rig, element, touch = false, storage, fade = 320, schedule = setTimeout}) {
  if (!element) return null;
  let saved;
  try {
    if (storage === undefined) storage = globalThis.sessionStorage;
    saved = storage?.getItem(STORAGE);
  } catch { /* The map also works with storage disabled. */ }
  const done = new Set((saved ?? '').split(','));
  const remaining = new Map();
  element.replaceChildren();
  for (const [kind, label] of Object.entries(steps(touch))) {
    // Older versions used "1" to suppress the hint for the whole visit.
    if (saved === '1' || done.has(kind)) continue;
    const item = element.ownerDocument.createElement('span');
    item.dataset.step = kind;
    item.textContent = label;
    element.append(item);
    remaining.set(kind, item);
  }
  element.hidden = !remaining.size;
  function complete(kind) {
    const item = remaining.get(kind);
    if (!item) return;
    remaining.delete(kind);
    done.add(kind);
    try { storage?.setItem(STORAGE, remaining.size ? [...done].filter(Boolean).join(',') : '1'); } catch {}
    item.classList.add('leaving');
    if (!remaining.size) rig.removeEventListener('input', onInput);
    schedule(() => {
      item.remove();
      if (!element.childElementCount) element.hidden = true;
    }, fade);
  }
  function onInput({kind}) {
    if (kind === 'move' || kind === 'zoom') complete(kind);
  }
  if (remaining.size) rig.addEventListener('input', onInput);
  return {shown: () => remaining.size > 0, complete};
}
