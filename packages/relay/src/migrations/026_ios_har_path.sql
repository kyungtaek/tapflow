-- Keep the file with its iOS bundle when a merge or split moves that platform.
ALTER TABLE app_bundle_ids ADD COLUMN ios_har_path TEXT
  CHECK (ios_har_path IS NULL OR platform = 'ios');
