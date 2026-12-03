// Which session started which: each desktop record's own id and its parent's. The table is a cache of files that have
// not changed, so every row is marked to be parsed again. Rows are kept, not deleted: a sync may leave old records
// for a reindex, and until then their title and archived flag must still be known.
export default `
ALTER TABLE desktop_records ADD COLUMN record_id TEXT;
ALTER TABLE desktop_records ADD COLUMN parent_id TEXT;
CREATE INDEX desktop_records_record ON desktop_records(record_id);
UPDATE desktop_records SET mtime = 0;
`;
