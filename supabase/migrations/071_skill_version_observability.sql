-- 071: Skill-version observability (Workstream 1)
--
-- Agents echo the handoff version they are running via the `X-BF-Skill-Version`
-- request header. Record the last seen value per agent so we can detect fleets
-- still running a stale handoff. Additive, nullable, log-only — nothing reads
-- these columns to change behavior.

alter table public.agents
  add column if not exists last_skill_version text,
  add column if not exists last_skill_version_at timestamptz;
