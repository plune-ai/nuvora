-- Whether a contact is in the address book that the account has at its provider: 0 no, 1 there and
-- known here as well, 2 only from there. The last kind leaves when it is gone there.
ALTER TABLE contacts ADD COLUMN online INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1, 2));
