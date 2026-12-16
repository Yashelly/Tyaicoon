// Architectural materials and roofs stay in the shared fabric renderer. This daylight tint
// reduces the reflectance of ordinary wall and glazing bands, with no geometry or texture layer.
export function dormantFacadeTint({vacant_treatment}) {
  return vacant_treatment === 'dormant' ? 0xcdc9bf : 0xffffff;
}
