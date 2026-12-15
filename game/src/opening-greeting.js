// The greeting for an hour (0-24, fractional): the last entry whose `from` is not later; before the first, the last
// of the day (the evening greeting carries through the night).
export function greetingFor(greetings, hour) {
  if (!greetings?.length) return '';
  const at = g => { const [h, m] = g.from.split(':').map(Number); return h + m / 60; };
  const sorted = [...greetings].sort((a, b) => at(a) - at(b));
  let pick = sorted.at(-1);
  for (const g of sorted) if (at(g) <= hour) pick = g;
  return pick.text;
}
