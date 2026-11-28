# Database

- `schema.sql`: the full schema for a new project (tables, row-level security, ownership checks, live updates).
- Numbered files are changes for a project created from an older `schema.sql`. Run each one you haven't run yet, in order, in the SQL Editor.
  - `002_realtime.sql`: live updates between devices
  - `003_fix_owner_check.sql`: fixes saving sets, session exercises and manual PRs
