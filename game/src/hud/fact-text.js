// Words and footnotes for facts (game/README.md, section 4; docs/MUNICIPAL.md, section 3). Pure functions over a fact
// `{value, status, source, date, method?, scope?, rank?, record?, reviewed?}` and the bundle's `sources.json`, so they run in node tests.
//
// A source line says who, when and how: a recorded value has no extra word ("Address Register, Centre of Registers, 1 Dec 2026"),
// a derived one starts with "counted from" or "counted on this map", an estimated one with "estimated from", a curated one carries
// "reviewed" and the date. Identical source lines share one numeral; beyond four, lines of one publisher and date share one footnote.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateText = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
export const number = n => Number(n).toLocaleString('en-GB', {maximumFractionDigits: 0});
export function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${number(n)}th`;
  return `${number(n)}${{1: 'st', 2: 'nd', 3: 'rd'}[n % 10] ?? 'th'}`;
}
export const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const km = m => `${m >= 10000 ? Math.round(m / 1000) : (m / 1000).toFixed(1)} km`;
export const metres = m => m >= 1000 ? km(m) : `${number(Math.round(m / 10) * 10 || m)} m`;
// A round, spoken distance: "about 150 m".
export const about = m => m >= 1000 ? `about ${(m / 1000).toFixed(1)} km` : `about ${number(Math.max(10, Math.round(m / 10) * 10))} m`;

export const value = fact => fact?.value;
const list = x => Array.isArray(x) ? x : x === undefined || x === null ? [] : [x];

// A short name of a source for the line at the bottom ("Transit timetable (GTFS)" is "the Transit timetable").
function sourceName(id, sources) {
  const entry = sources?.[id];
  const name = entry?.name ?? id;
  return name.replace(/\s*\(.*?\)\s*$/, '').trim();
}
const THE = new Set(['gtfs']);

// The text of the source line for a fact; `null` when the fact has no source (no source, no line).
export function sourceLine(fact, sources) {
  if (!fact || fact.source === undefined || fact.source === null) return null;
  // The district polygons only place a thing; the value is the other sources' (first the one that dates it).
  const all = list(fact.source).filter(id => id !== 'scene');
  const ids = all.filter(id => id !== 'districts').length ? all.filter(id => id !== 'districts') : all;
  const when = dateText(fact.reviewed ?? fact.date);
  const names = ids.slice(0, 2).map(id => id === 'wikidata' && fact.record ? `Wikidata ${fact.record}` : sourceName(id, sources));
  const who = names.join(' and ');
  const the = ids.length === 1 && THE.has(ids[0]);
  const status = String(fact.status ?? 'Observed');
  if (fact.reviewed) return `${who || 'Curated record'}, reviewed ${when}`;
  if (fact.scope === 'map' || (!ids.length)) return 'counted on this map';
  if (status === 'Estimated') return `estimated from ${the ? 'the ' : ''}${who}${when ? `, ${when}` : ''}`;
  if (status === 'Derived') {
    // "counted" for counts, "derived" for everything else worked out (a distance, a place in a polygon, a length).
    const how = /\bcount|number of|trips|departures|points|platforms|vehicles|registered|addresses|buildings/i.test(String(fact.method ?? 'count')) ? 'counted' : 'derived';
    return `${how} from ${the ? 'the ' : ''}${who}${when ? (the ? ` for ${when}` : `, ${when}`) : ''}`;
  }
  return the ? `${who} for ${when}` : `${who}${when ? `, ${when}` : ''}`;
}

// Who published a fact and when, without how it was used: lines of one publisher and date may share one footnote.
export function sourceKey(fact) {
  if (!fact || fact.source === undefined || fact.source === null) return null;
  const all = list(fact.source).filter(id => id !== 'scene');
  const ids = all.filter(id => id !== 'districts').length ? all.filter(id => id !== 'districts') : all;
  if (fact.scope === 'map' || !ids.length) return 'map';
  return `${ids.slice(0, 2).map(id => (id === 'wikidata' && fact.record ? `wikidata:${fact.record}` : id)).join('+')}@${fact.reviewed ?? fact.date ?? ''}`;
}

// One footnote for several source lines of the same publisher and date: "the Transit timetable for 4 Dec 2026 (recorded; counted)".
const HOW = /^(counted|derived|estimated) from /;
export function mergedSourceText(texts) {
  const unique = [...new Set(texts)];
  if (unique.length === 1) return unique[0];
  const rest = unique.map(t => t.replace(HOW, '').replace(/^the /, ''));
  if (rest.every(r => r === rest[0])) {
    const hows = [...new Set(unique.map(t => HOW.exec(t)?.[1] ?? 'recorded'))];
    return `${rest[0]} (${hows.join('; ')})`;
  }
  return unique.join('; ');
}

// Numbers the footnotes of a view. `cites`: in order of appearance, `{text, key}` or null (no source, no mark). Identical texts share a
// numeral; when there are more than `cap` source lines, those of one publisher and date merge into one. Numerals are consecutive in order of
// first appearance. No line is ever dropped to stay under the cap: past it the source list is simply longer (the column scrolls).
export function numberSources(cites, cap = 4) {
  const groups = [], byText = new Map();
  for (const c of cites) if (c?.text && !byText.has(c.text)) { const g = {texts: [c.text], keys: [c.key ?? c.text]}; byText.set(c.text, g); groups.push(g); }
  let merged = groups;
  if (groups.length > cap) {
    const byKey = new Map();
    merged = [];
    for (const g of groups) {
      const key = g.keys[0];
      if (key && byKey.has(key)) { const m = byKey.get(key); m.texts.push(...g.texts); for (const t of g.texts) byText.set(t, m); }
      else { byKey.set(key, g); merged.push(g); }
    }
  }
  merged.forEach((g, i) => { g.n = i + 1; g.uses = 0; });
  const marks = cites.map(c => { const g = c?.text ? byText.get(c.text) : null; if (g) g.uses++; return g ? g.n : 0; });
  return {marks, sources: merged.map(g => ({n: g.n, text: mergedSourceText(g.texts), uses: g.uses}))};
}

// A footnote numeral right after a digit reads as an exponent ("pr. 7⁵"): it gets a narrow space before it, a no-break one (U+202F), so the
// mark never wraps away from its number.
export const THIN_SPACE = '\u202F';
// A house number stays with its street: the space between an abbreviated street name ("Market Road", "Garden Avenue") or any word that
// ends in a full stop and the number after it becomes a no-break space, so a line never breaks as "Market Road" / "7". One character for
// one, so offsets (search highlights) are kept.
export const keepAddress = text => String(text ?? '').replace(/(\p{L}\.) (?=\d)/gu, '$1\u00A0');
export const markGap = before => (/\d$/.test(String(before ?? '')) ? THIN_SPACE : '');

// How a fact's status reads in words (the sign is never the only cue).
export const STATUS_WORDS = {Observed: 'Recorded', Derived: 'Derived', Estimated: 'Estimated', Synthetic: 'Synthetic'};
export const statusOf = fact => ({Observed: 'observed', Derived: 'derived', Estimated: 'estimated'}[fact?.status] ?? 'observed');

// Numbers the footnotes: lines that cite the same source share a numeral, in order of first appearance.
export function footnotes() {
  const byText = new Map();
  return {
    mark(text) {
      if (!text) return 0;
      if (!byText.has(text)) byText.set(text, {n: byText.size + 1, text, uses: 0});
      const entry = byText.get(text);
      entry.uses++;
      return entry.n;
    },
    drop(text) { const e = byText.get(text); if (e) e.uses--; },
    all: () => [...byText.values()],
  };
}

// "like 125 of the 321 multi-apartment buildings in Lazdynai": a count with its yardstick.
export function floorsText(f) {
  const v = f?.value;
  if (!v || !(v.floors >= 1)) return null;
  const n = v.floors, base = plural(n, 'floor');
  if (v.like && v.of && v.of > 1) return `${base}, like ${number(v.like)} of the ${number(v.of)} ${String(v.purpose ?? 'building').toLowerCase()} buildings in ${v.district ?? 'the district'}`;
  return base;
}

// A rank is worth saying only when the thing is sharply placed: in the top or bottom tenth of its set. Otherwise nothing.
export const sharpRank = rank => Boolean(rank?.position && rank?.of > 1 && (rank.position <= Math.max(1, Math.floor(rank.of / 10)) || rank.position > rank.of - Math.floor(rank.of / 10)));
// "2nd of 2,869 streets with addresses", or '' when the rank is not sharp.
export function rankText(rank, noun) {
  if (!sharpRank(rank)) return '';
  if (rank.position === 1) return `the most of ${number(rank.of)} ${noun ?? rank.set ?? ''}`.trim();
  return `${ordinal(rank.position)} of ${number(rank.of)} ${noun ?? rank.set ?? ''}`.trim();
}

// Whether a set of vehicles-on-the-road counts (series of 5-minute steps from 00:00) has a value at `seconds` of the service day.
export function seriesAt(series, seconds) {
  const counts = series?.counts, step = (series?.step_min ?? 5) * 60;
  if (!Array.isArray(counts) || !counts.length) return null;
  const i = Math.min(counts.length - 1, Math.max(0, Math.floor(seconds / step)));
  return counts[i];
}
// The largest sum of several series at each step (the city by mode), and the step of its peak.
export const sumSeries = all => {
  const n = Math.max(0, ...all.map(s => s?.counts?.length ?? 0));
  return {step_min: all[0]?.step_min ?? 5, counts: Array.from({length: n}, (_, i) => all.reduce((a, s) => a + (s?.counts?.[i] ?? 0), 0))};
};
