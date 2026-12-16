// Short group names from NKERP's OfficeName.

// Faiz-e-Husaini is spelt many ways: "Faiz E Husaini", "Fayz E Husayni",
// "Faize Husaini", "Faiz E Husainy", "Faiz-e-Husaini", "Fayz e Husayni" ...
const FH_PREFIX = /^\s*fa[iy]z(?:e|[\s-]+e)?[\s-]*hus+a[iy]n[iy](?![a-z])/i;

const GENERIC = new Set([
  'international', 'trust', 'travels', 'travel', 'tours', 'tour',
  'llc', 'ltd', 'inc', 'pvt', 'co', 'and', '&',
]);

function words(s: string): string[] {
  return s
    .split(/\s+/)
    .map((w) => w.replace(/^[.,]+|[.,]+$/g, ''))
    .filter(Boolean);
}

function titleCase(w: string): string {
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

export function isFaizHusaini(officeName: string): boolean {
  return FH_PREFIX.test(officeName ?? '');
}

export function shortName(officeName: string): string {
  const name = (officeName ?? '').trim();
  if (!name) return 'Unknown';

  if (FH_PREFIX.test(name)) {
    const rest = words(name.replace(FH_PREFIX, '')).filter((w) => !GENERIC.has(w.toLowerCase()));
    return rest.length ? `FH ${rest.join(' ').toUpperCase()}` : 'FH';
  }

  const rest = words(name).filter((w) => {
    const l = w.toLowerCase();
    return !GENERIC.has(l) && l !== 'n';
  });
  if (!rest.length) return words(name).map(titleCase).join(' ');
  return rest.map(titleCase).join(' ');
}
