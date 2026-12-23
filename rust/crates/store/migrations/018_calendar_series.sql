-- Events that repeat. One row is the whole series: `series` is JSON with the rule, the zone it
-- is kept in, and the dates that are left out or changed. Its dates are worked out when they
-- are asked for. NULL is an event with one date.
ALTER TABLE calendar_events ADD COLUMN series TEXT;
