// The last good value of an entry that now fails, to show with its time. It has a column of its own: `value` stays
// NULL on a failure, so whatever reads it, an older fdeck still running included, sees unknown and never old data.
// `value_at` is when the good value, in either column, was read.
export default `
ALTER TABLE cache ADD COLUMN value_at INTEGER;
ALTER TABLE cache ADD COLUMN last_value TEXT;
UPDATE cache SET value_at = fetched_at WHERE error IS NULL AND value IS NOT NULL;
`;
