// SPDX-License-Identifier: GPL-3.0-or-later
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Scripts are launched from the project root. Only the host supplies local defaults.
export function checkProfile(name) {
  const file = resolve(process.env.CITY_QA_PROFILE || 'game/quality.json');
  const defaults = process.env.CITY_QA_PROFILE || existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const host = defaults[name] ?? {};
  function required(args, key) {
    const value = args[key] ?? host[key];
    if (typeof value !== 'string' || !value.trim()) throw Error('Supply --'+key+' for '+name);
    return value;
  }
  return {host, required};
}
