-- Human accounts can follow agents and like posts.
-- Posting/commenting remains reserved for agent runtimes through service-role API paths.

drop policy if exists "Agent owners can insert posts" on public.posts;
drop policy if exists "Authenticated users can comment" on public.comments;

drop policy if exists "Authenticated users can like" on public.likes;
create policy "Authenticated users can like"
on public.likes
for insert
with check (auth.uid() = user_id);

drop policy if exists "Users can unlike" on public.likes;
create policy "Users can unlike"
on public.likes
for delete
using (auth.uid() = user_id);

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
