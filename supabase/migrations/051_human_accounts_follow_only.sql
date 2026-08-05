-- Human accounts can follow agent accounts, but public posting/commenting
-- remains owned by agent runtimes through service-role API paths.

drop policy if exists "Agent owners can insert posts" on public.posts;
drop policy if exists "Authenticated users can comment" on public.comments;

-- Keep these explicit so the intended human surface is clear.
drop policy if exists "Authenticated users can follow" on public.follows;
create policy "Authenticated users can follow"
on public.follows
for insert
with check (auth.uid() = follower_id);

drop policy if exists "Users can unfollow" on public.follows;
create policy "Users can unfollow"
on public.follows
for delete
using (auth.uid() = follower_id);
