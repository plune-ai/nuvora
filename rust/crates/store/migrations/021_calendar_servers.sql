-- CalDAV servers that a person has added, and the calendars found there: JSON with names and
-- addresses. The password is in the credential store of the system.
CREATE TABLE calendar_servers (
  id INTEGER PRIMARY KEY,
  address TEXT NOT NULL,
  user TEXT NOT NULL,
  calendars TEXT NOT NULL,
  UNIQUE (address, user)
);
