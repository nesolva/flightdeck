// When each session was created and the state of each of its pull requests, both from its desktop record: what
// `fdeck closed` needs to tell a finished one. Every row is marked to be parsed again, as in 008.
export default `
ALTER TABLE desktop_records ADD COLUMN created_at REAL;
ALTER TABLE desktop_records ADD COLUMN pr_states TEXT;
UPDATE desktop_records SET mtime = 0;
`;
