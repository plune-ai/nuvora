-- What a person has chosen in Settings: one row with JSON. A choice that is not in it has its
-- default, so a new setting needs no migration.
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value TEXT NOT NULL
);
