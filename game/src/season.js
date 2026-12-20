// SPDX-License-Identifier: GPL-3.0-or-later
import {civilParts, clockFormatter, TIME_PARAMETER, validDate} from './start-time.js';
import {setWeather} from './weather.js';

const defaults = {spring: '03-15', summer: '06-01', autumn: '09-15', winter: '12-01'};
const names = Object.keys(defaults);

// Each start is inclusive. Exactly one interval crosses New Year, whichever season that is.
export function seasonOf(date, starts = defaults) {
  if (!validDate(date)) throw new RangeError('Expected a calendar date in YYYY-MM-DD form');
  const days = names.map(name => starts?.[name]);
  if (days.some(day => typeof day !== 'string' || !validDate('2001-' + day)) ||
      Object.keys(starts).length !== names.length ||
      days.filter((day, i) => day <= days.at(i - 1)).length !== 1) {
    throw new RangeError('Expected four distinct annual MM-DD dates in seasonal order');
  }
  const day = date.slice(5);
  return names.find((name, i) => {
    const start = starts[name], end = days[(i + 1) % days.length];
    return start < end ? day >= start && day < end : day >= start || day < end;
  });
}

// Feed the opening frame and subsequent changes of city date through the same calendar.
// A weather override survives clock paints and midnights within the season.
export function followSeasons(params, starts) {
  const chosen = params.get('season'), date = params.get('date');
  const fixed = TIME_PARAMETER.test(params.get('time')) || params.get('shots') === '1' ||
    params.get('bench') === '1' || params.get('perf') === 'report';
  const forced = names.includes(chosen) ? chosen : fixed && !validDate(date) ? 'summer' : null;
  let previous;
  return cityDate => {
    // Scenes without a clock use the viewer's local day.
    const day = cityDate ?? (validDate(date) ? date : civilParts(Date.now(), clockFormatter()).date);
    const season = forced ?? seasonOf(day, starts);
    if (season === previous) return;
    previous = season;
    setWeather({snow: season === 'winter' ? 1 : 0});
  };
}
