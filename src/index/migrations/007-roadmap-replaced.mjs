// A roadmap whose own status line says it is deprecated or superseded (`parse.mjs`).
export default `
ALTER TABLE roadmaps ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0;
`;
