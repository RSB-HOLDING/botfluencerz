-- 050: Public buckets can serve object URLs without allowing broad object listing.

drop policy if exists "Public read access on posts bucket" on storage.objects;
