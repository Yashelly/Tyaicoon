// Which build this page is (vite.config.js __BUILD__): the commit (short hash, "+" for a working tree with local
// changes) and the build time in UTC. The dev server has none.
/* global __BUILD__ */
export const BUILD = typeof __BUILD__ !== 'undefined' ? __BUILD__ : {commit: 'dev', time: null};
export const buildLabel = (build = BUILD) => build?.time ? `${build.commit} ${build.time.slice(5, 16).replace('T', ' ')}` : `${build?.commit ?? 'unknown'}`;
export const sameBuild = (a, b) => Boolean(a && b) && a.commit === b.commit && a.time === b.time;
