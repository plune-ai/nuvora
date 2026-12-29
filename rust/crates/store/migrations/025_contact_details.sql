-- What a contact file said beyond the name and the address: whole lines of a version 3 vCard.
ALTER TABLE contacts ADD COLUMN details TEXT NOT NULL DEFAULT '';
