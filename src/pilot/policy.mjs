// Whether the autopilot may merge a release into its default branch. The answer is a word the prompt carries
// (`merge=never` or `merge=after-review`); anything it cannot read is `never`.
export const MERGE_VALUES = ['never', 'after-review'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// `merge` maps "<owner>" or "<owner>/<repo>", in any case, to a value. The exact repo wins over the owner; no entry,
// an odd value or a repo with no GitHub remote (`slug` null or not owner/repo) is `never`.
export function mergePolicy(config, slug) {
  const merge = config?.pilot?.merge;
  if (!isObject(merge) || typeof slug !== 'string') return 'never';
  const parts = slug.trim().toLowerCase().split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return 'never';
  const byName = new Map(Object.entries(merge).map(([key, value]) => [key.trim().toLowerCase(), value]));
  const repo = parts.join('/');
  // An entry for the repo that says something odd does not fall back to the owner: the closest word decides.
  const value = byName.has(repo) ? byName.get(repo) : byName.get(parts[0]);
  return MERGE_VALUES.includes(value) ? value : 'never';
}
