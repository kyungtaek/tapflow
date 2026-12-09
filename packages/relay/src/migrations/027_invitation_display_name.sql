-- A nickname suggested by the inviter; pre-existing and unnamed invitations remain NULL.
ALTER TABLE invitations ADD COLUMN display_name TEXT CHECK (display_name IS NULL OR (trim(display_name) <> '' AND length(display_name) <= 100));
