// The display needs the inputs to stateAt() and the roster, including terminal
// turns. Keep queue history, collision checks and route callbacks in the worker.
const shapeKeys = new WeakMap();

export function packFollowPair(pair, index) {
  const {shapes} = index.data;
  let keys = shapeKeys.get(shapes);
  if (!keys) {
    keys = new Map();
    for (const [id, shape] of Object.entries(shapes)) keys.set(shape, id);
    shapeKeys.set(shapes, keys);
  }
  // Timetable shapes already exist on both sides. Send generated paths in
  // the same message so structured clone preserves identity across ticks.
  const reference = shape => keys.get(shape) ?? shape;
  function pack({t, shown}) {
    const rows = [];
    for (const [id, e] of shown) {
      const {kind, metre, length, lateral, floor, floorBudget} = e;
      const row = {id, kind, shape: reference(e.shape), metre, length, lateral, floor, floorBudget};
      if (e.blend) row.blend = e.blend;
      if (e.heldFor != null) row.heldFor = e.heldFor;
      if (e.entering != null) row.entering = e.entering;
      if (e.loop) row.loop = true;
      if (e.access) row.access = e.access;
      if (e.layover) row.next = e.layover.to[0];
      if (e.reservation) {
        const space = e.reservation;
        row.reservation = {metre: space.metre, lateral: space.lateral, loop: Boolean(space.loop)};
      }
      if (e.transfer) {
        const {incoming, cursor, xy} = e.transfer;
        row.transfer = {id: incoming.trip[0], shape: reference(incoming.shape), cursor, xy};
      }
      rows.push(row);
    }
    return {t, rows};
  }
  return {a: pack(pair.a), b: pack(pair.b)};
}

export function unpackFollowPair(packet, index) {
  const shape = ref => typeof ref === 'string' ? index.data.shapes[ref] : ref;
  function unpack({t, rows}) {
    const shown = new Map();
    for (const row of rows) {
      const {id, kind, metre, length, lateral, floor, floorBudget, blend, heldFor, entering, access, reservation} = row;
      const entry = {trip: index.byId.get(id), kind, shape: shape(row.shape), metre, length, lateral,
        floor, floorBudget, blend, heldFor, entering, access, reservation};
      if (row.loop) entry.loop = entry.shape;
      if (row.next != null) entry.layover = {to: index.byId.get(row.next)};
      if (row.transfer) {
        const {id, shape: ref, cursor, xy} = row.transfer;
        entry.transfer = {incoming: {trip: index.byId.get(id), shape: shape(ref)}, cursor, xy};
      }
      shown.set(id, entry);
    }
    return {t, shown};
  }
  return {a: unpack(packet.a), b: unpack(packet.b)};
}
