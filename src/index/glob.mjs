// A small glob matcher. `**` crosses directories, dot ones included, which `path.matchesGlob` does not do.
export function globToRegExp(glob) {
  // A run of `**/` means what one does, and each would otherwise add a level of backtracking.
  glob = glob.replace(/(?:\*\*\/){2,}/g, '**/');
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) {
      source += '(?:[^/]*/)*';
      i += 2;
    } else if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      source += '(?:/.*)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (glob[i] === '*') {
      source += '[^/]*';
    } else if (glob[i] === '?') {
      source += '[^/]';
    } else {
      source += glob[i].replace(/[.+^${}()|[\]\\]/, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

export function globMatcher(globs) {
  const patterns = globs.map(globToRegExp);
  return (value) => patterns.some((pattern) => pattern.test(value));
}
