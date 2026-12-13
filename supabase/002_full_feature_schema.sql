-- SenseNova Provider: Supabase baseline schema for application tables absent from the uploaded migration set.
-- Run this file first, then 002-016 in lexical order. All app tables use RLS; the bot uses the server-only service role.
create extension if not exists pgcrypto;

create table if not exists public.bot_users (
  chat_id bigint primary key, username text, timezone text not null default 'Asia/Dhaka',
  proactive_enabled boolean not null default true, paused boolean not null default false,
  quiet_start text not null default '23:00', quiet_end text not null default '07:00',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.bot_scheduled_tasks (
  id uuid primary key default gen_random_uuid(), chat_id bigint not null, message text not null,
  due_at timestamptz not null, status text not null default 'pending' check (status in ('pending','sent','cancelled','failed')),
  repeat_rule text, created_at timestamptz not null default now()
);
create index if not exists bot_scheduled_tasks_due_idx on public.bot_scheduled_tasks(status,due_at);
create index if not exists bot_scheduled_tasks_chat_idx on public.bot_scheduled_tasks(chat_id,created_at desc);
create table if not exists public.bot_memories (
  id uuid primary key default gen_random_uuid(), chat_id bigint not null, content text not null, created_at timestamptz not null default now()
);
create index if not exists bot_memories_chat_idx on public.bot_memories(chat_id,created_at desc);
create table if not exists public.bot_todos (
  id uuid primary key default gen_random_uuid(), chat_id bigint not null, title text not null,
  priority text not null default 'normal', due_at timestamptz, done boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.bot_expenses (
  id uuid primary key default gen_random_uuid(), chat_id bigint not null, amount numeric(14,2) not null check(amount > 0),
  category text not null default 'other', note text, created_at timestamptz not null default now()
);
create table if not exists public.bot_habits (
  id uuid primary key default gen_random_uuid(), chat_id bigint not null, name text not null, created_at timestamptz not null default now(),
  unique(chat_id,name)
);
create table if not exists public.bot_habit_logs (
  id uuid primary key default gen_random_uuid(), habit_id uuid not null references public.bot_habits(id) on delete cascade,
  chat_id bigint not null, log_date date not null, created_at timestamptz not null default now(), unique(habit_id,log_date)
);

-- Default-deny direct client access. SUPABASE_SERVICE_ROLE_KEY is used only by the Render server.
do $$ declare t text; begin
  foreach t in array array['bot_users','bot_scheduled_tasks','bot_memories','bot_todos','bot_expenses','bot_habits','bot_habit_logs'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;


-- ===== Original migration 002_agent_task_engine.sql =====
-- Phase 2: persistent autonomous task queue and step checkpoints.
-- Run this in the Supabase SQL editor before deploying Phase 2.

create table if not exists public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  title text not null check (char_length(title) between 1 and 120),
  objective text not null check (char_length(objective) between 1 and 2000),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'paused', 'completed', 'cancelled', 'failed', 'needs_review')),
  current_step integer not null default 0 check (current_step >= 0),
  total_steps integer not null check (total_steps between 1 and 8),
  result text,
  last_error text,
  lease_until timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists agent_tasks_queue_idx
  on public.agent_tasks (status, created_at);
create index if not exists agent_tasks_owner_idx
  on public.agent_tasks (chat_id, created_at desc);

create table if not exists public.agent_task_steps (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  step_order integer not null check (step_order between 1 and 8),
  instruction text not null check (char_length(instruction) between 1 and 2000),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'completed', 'failed', 'needs_review', 'skipped')),
  result text,
  last_error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (task_id, step_order)
);

create index if not exists agent_task_steps_queue_idx
  on public.agent_task_steps (task_id, status, step_order);

-- The application uses the Supabase service-role key. Keep these tables unavailable
-- to anonymous clients; privileged server-side access bypasses RLS where configured.
alter table public.agent_tasks enable row level security;
alter table public.agent_task_steps enable row level security;


-- ===== Original migration 003_agent_task_spacing.sql =====
-- Phase 4: persist the next eligible execution time for each agent task.
-- Existing queued tasks become eligible immediately after this migration.
ALTER TABLE public.agent_tasks
  ADD COLUMN IF NOT EXISTS next_run_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS agent_tasks_due_queue_idx
  ON public.agent_tasks (status, next_run_at);


-- ===== Original migration 004_persistent_automations.sql =====
-- Phase 5: persistent Python scripts, browser monitors, and scheduled runs.
create table if not exists public.agent_scripts (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '',
  kind text not null check (kind in ('python', 'browser')),
  source text,
  input_data jsonb,
  target_url text,
  browser_actions jsonb,
  schedule_type text not null check (schedule_type in ('manual', 'once', 'interval')),
  interval_minutes integer check (interval_minutes is null or interval_minutes between 1 and 10080),
  next_run_at timestamptz,
  lease_until timestamptz,
  until_text text,
  max_runs integer check (max_runs is null or max_runs between 1 and 10000),
  run_count integer not null default 0,
  status text not null default 'active' check (status in ('active','running','paused','completed','cancelled','failed')),
  notify_on_match boolean not null default true,
  last_run_at timestamptz,
  last_result text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((schedule_type = 'interval' and interval_minutes is not null) or schedule_type <> 'interval'),
  check ((kind = 'python' and source is not null) or (kind = 'browser' and target_url is not null and browser_actions is not null))
);
create index if not exists agent_scripts_due_idx on public.agent_scripts(status, next_run_at) where next_run_at is not null;
create index if not exists agent_scripts_owner_idx on public.agent_scripts(chat_id, created_at desc);

create table if not exists public.agent_script_runs (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.agent_scripts(id) on delete cascade,
  status text not null check (status in ('success','matched','failed')),
  output text not null default '',
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now()
);
create index if not exists agent_script_runs_history_idx on public.agent_script_runs(script_id, started_at desc);

alter table public.agent_scripts enable row level security;
alter table public.agent_script_runs enable row level security;


-- ===== Original migration 005_agent_knowledge.sql =====
-- Phase 6.4: durable, chat-scoped workflow and project knowledge.
-- Personal memories remain in bot_memories and retain their existing explicit-save policy.
create table if not exists public.agent_knowledge (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  category text not null check (category in ('user','project','workflow','script','failure','knowledge')),
  title text not null check (char_length(title) between 1 and 120),
  content text not null check (char_length(content) between 1 and 4000),
  tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_knowledge_owner_idx on public.agent_knowledge(chat_id, updated_at desc);
create index if not exists agent_knowledge_category_idx on public.agent_knowledge(chat_id, category, updated_at desc);
alter table public.agent_knowledge enable row level security;


-- ===== Original migration 006_agent_usage.sql =====
-- Phase 6.6: token/request telemetry for usage limits and resource planning.
-- Store counts only; never store prompts, tool arguments, API keys, or model outputs.
create table if not exists public.agent_usage_events (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint,
  provider text not null default 'unknown',
  model text not null default 'unknown',
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  purpose text not null default 'agent',
  created_at timestamptz not null default now()
);
create index if not exists agent_usage_owner_idx on public.agent_usage_events(chat_id, created_at desc);
create index if not exists agent_usage_date_idx on public.agent_usage_events(created_at desc);
alter table public.agent_usage_events enable row level security;

-- Bounded retry counters used by the autonomous recovery supervisor.
alter table public.agent_task_steps
  add column if not exists attempt_count integer not null default 0 check (attempt_count >= 0);
alter table public.agent_scripts
  add column if not exists failure_count integer not null default 0 check (failure_count >= 0);


-- ===== Original migration 007_instabox_agent_jobs.sql =====
-- Phase 7: durable process tracking for the user's own InstaBox machine.
create table if not exists public.instabox_agent_jobs (
  id uuid primary key,
  chat_id bigint not null,
  name text not null,
  status text not null default 'starting' check (status in ('starting','running','stopped','completed_or_exited','failed')),
  pid bigint,
  working_directory text not null default '/data/home',
  run_as_root boolean not null default false,
  log_path text not null,
  last_error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index if not exists instabox_agent_jobs_owner_created_idx
  on public.instabox_agent_jobs(chat_id, created_at desc);
alter table public.instabox_agent_jobs enable row level security;


-- ===== Original migration 008_multi_agent_execution.sql =====
-- Phase 8: durable OpenCode/Codex delegation and task-step continuation.
create table if not exists public.agent_delegations (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  task_id uuid references public.agent_tasks(id) on delete set null,
  step_id uuid references public.agent_task_steps(id) on delete set null,
  parent_delegation_id uuid references public.agent_delegations(id) on delete set null,
  provider text not null check (provider in ('opencode','codex')),
  mode text not null default 'implementation' check (mode in ('implementation','review','exploration')),
  complexity text not null default 'medium' check (complexity in ('low','medium','high')),
  status text not null default 'queued' check (status in ('queued','starting','running','completed','failed','cancelled','needs_review')),
  working_directory text not null default '/workspace',
  prompt_sha256 text,
  session_id text,
  instabox_job_id uuid references public.instabox_agent_jobs(id) on delete set null,
  pid bigint,
  status_path text not null,
  log_path text not null,
  output_summary text,
  last_error text,
  exit_code integer,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  notified_at timestamptz
);
create index if not exists agent_delegations_owner_idx on public.agent_delegations(chat_id, created_at desc);
create index if not exists agent_delegations_task_idx on public.agent_delegations(task_id, status, created_at desc);
create index if not exists agent_delegations_active_idx on public.agent_delegations(chat_id, status) where status in ('queued','starting','running');
alter table public.agent_delegations enable row level security;

create table if not exists public.agent_execution_events (
  id uuid primary key default gen_random_uuid(),
  delegation_id uuid not null references public.agent_delegations(id) on delete cascade,
  chat_id bigint not null,
  event_type text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_execution_events_delegation_idx on public.agent_execution_events(delegation_id, created_at);
alter table public.agent_execution_events enable row level security;

create table if not exists public.agent_checkpoints (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  delegation_id uuid references public.agent_delegations(id) on delete set null,
  chat_id bigint not null,
  checkpoint_type text not null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_checkpoints_task_idx on public.agent_checkpoints(task_id, created_at desc);
alter table public.agent_checkpoints enable row level security;

alter table public.agent_task_steps add column if not exists delegation_id uuid references public.agent_delegations(id) on delete set null;
alter table public.agent_task_steps drop constraint if exists agent_task_steps_status_check;
alter table public.agent_task_steps add constraint agent_task_steps_status_check
  check (status in ('pending','running','waiting_agent','completed','failed','needs_review','skipped'));


-- ===== Original migration 009_root_control.sql =====
-- Phase 8 root-capable control plane. Critical approvals are one-time and expire.
create table if not exists public.agent_root_approvals (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  action text not null check (action in ('status','install_packages','service_status','service_restart','disk_usage')),
  args jsonb not null default '{}'::jsonb,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','executing','executed','rejected','expired','failed')),
  result jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  executed_at timestamptz
);
create index if not exists agent_root_approvals_owner_idx on public.agent_root_approvals(chat_id,created_at desc);
create index if not exists agent_root_approvals_pending_idx on public.agent_root_approvals(chat_id,status,expires_at) where status='pending';
alter table public.agent_root_approvals enable row level security;

create table if not exists public.agent_root_audit (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  action text not null,
  args jsonb not null default '{}'::jsonb,
  reason text,
  outcome text not null check (outcome in ('requested','approved','rejected','executed','failed','expired')),
  result_summary text,
  approval_id uuid references public.agent_root_approvals(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists agent_root_audit_owner_idx on public.agent_root_audit(chat_id,created_at desc);
alter table public.agent_root_audit enable row level security;


-- ===== Original migration 010_rag_core.sql =====
-- Phase 11 (Agentic RAG) — step 1 of 6: core tables.
-- Runs on any Postgres. No pgvector needed here; vectors are added in 012.
-- Every row is scoped by chat_id, and every search function filters on it.

create table if not exists public.rag_sources (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  title text not null check (char_length(title) between 1 and 200),
  uri text,                                   -- URL, file name or note reference
  kind text not null default 'text' check (kind in ('text','url','file','note','knowledge')),
  content_hash text not null,                 -- sha256 of the cleaned text; stops duplicate ingests
  char_count integer not null default 0 check (char_count >= 0),
  chunk_count integer not null default 0 check (chunk_count >= 0),
  status text not null default 'processing' check (status in ('processing','ready','failed')),
  last_error text,
  tags text[] not null default '{}',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rag_sources_unique_content unique (chat_id, content_hash)
);
create index if not exists rag_sources_owner_idx on public.rag_sources(chat_id, created_at desc);
create index if not exists rag_sources_status_idx on public.rag_sources(chat_id, status);

create table if not exists public.rag_chunks (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.rag_sources(id) on delete cascade,
  chat_id bigint not null,
  chunk_index integer not null check (chunk_index >= 0),
  heading text,                               -- nearest heading, used as retrieval context
  content text not null check (char_length(content) between 1 and 6000),
  token_estimate integer not null default 0,
  -- 'simple' config keeps search language-neutral (English, Bengali, mixed text).
  fts tsvector generated always as (
    to_tsvector('simple'::regconfig, coalesce(heading, '') || ' ' || content)
  ) stored,
  created_at timestamptz not null default now(),
  constraint rag_chunks_unique_position unique (source_id, chunk_index)
);
create index if not exists rag_chunks_owner_idx on public.rag_chunks(chat_id, source_id, chunk_index);
create index if not exists rag_chunks_fts_idx on public.rag_chunks using gin (fts);

alter table public.rag_sources enable row level security;
alter table public.rag_chunks enable row level security;


-- ===== Original migration 011_rag_keyword_search.sql =====
-- Phase 11 — step 2 of 6: keyword (full-text) search. Works without pgvector.
-- This is also the automatic fallback if the vector step (012) is not installed.

-- Turn a natural-language question into an OR-style tsquery ("deploy | bot | error").
-- plainto_tsquery() ANDs every word, which returns nothing for real questions.
create or replace function public.rag_or_tsquery(p_text text)
returns tsquery
language plpgsql
immutable
as $$
declare
  words text;
begin
  select string_agg(distinct w, ' | ')
    into words
  from regexp_split_to_table(
         lower(regexp_replace(coalesce(p_text, ''), '[^[:alnum:][:space:]_]', ' ', 'g')),
         '\s+'
       ) as w
  where char_length(w) > 2
    and w <> all (array[
      'the','and','for','are','was','were','with','that','this','these','those','from','have','has','had',
      'you','your','his','her','its','our','their','who','whom','what','when','where','why','how','which',
      'can','could','would','should','will','shall','may','might','must','not','but','any','all','about',
      'into','than','then','them','they','does','did','doing','been','being','also','just','there','here',
      'tell','give','show','please'
    ]);
  if words is null or words = '' then
    return null;
  end if;
  return to_tsquery('simple'::regconfig, words);
end;
$$;

create or replace function public.rag_search_fts(
  p_chat_id bigint,
  p_query text,
  p_limit integer default 10,
  p_source_ids uuid[] default null
)
returns table (
  id uuid,
  source_id uuid,
  chunk_index integer,
  heading text,
  content text,
  source_title text,
  source_uri text,
  score double precision,
  lex_rank integer,
  sem_rank integer,
  similarity double precision
)
language sql
stable
as $$
  with q as (select public.rag_or_tsquery(p_query) as tsq),
  ranked as (
    select c.id, c.source_id, c.chunk_index, c.heading, c.content,
           ts_rank_cd(c.fts, q.tsq) as r,
           row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc) as rn
    from public.rag_chunks c, q
    where c.chat_id = p_chat_id
      and q.tsq is not null
      and c.fts @@ q.tsq
      and (p_source_ids is null or c.source_id = any(p_source_ids))
    order by r desc
    limit greatest(1, least(coalesce(p_limit, 10), 50))
  )
  select r.id, r.source_id, r.chunk_index, r.heading, r.content,
         s.title, s.uri,
         (1.0 / (60 + r.rn))::double precision as score,
         r.rn::integer as lex_rank,
         null::integer as sem_rank,
         null::double precision as similarity
  from ranked r
  join public.rag_sources s on s.id = r.source_id and s.status = 'ready'
  order by r.rn;
$$;

-- Adjacent chunks, so an answer can use the text just before/after a hit.
create or replace function public.rag_neighbors(
  p_chat_id bigint,
  p_chunk_ids uuid[],
  p_window integer default 1
)
returns table (
  id uuid,
  source_id uuid,
  chunk_index integer,
  heading text,
  content text,
  source_title text,
  source_uri text,
  is_hit boolean
)
language sql
stable
as $$
  with hits as (
    select c.source_id, c.chunk_index
    from public.rag_chunks c
    where c.chat_id = p_chat_id and c.id = any(p_chunk_ids)
  )
  select distinct c.id, c.source_id, c.chunk_index, c.heading, c.content,
         s.title, s.uri, (c.id = any(p_chunk_ids)) as is_hit
  from public.rag_chunks c
  join hits h on h.source_id = c.source_id
   and c.chunk_index between h.chunk_index - greatest(0, least(coalesce(p_window, 1), 3))
                         and h.chunk_index + greatest(0, least(coalesce(p_window, 1), 3))
  join public.rag_sources s on s.id = c.source_id
  where c.chat_id = p_chat_id
  order by c.source_id, c.chunk_index;
$$;

create or replace function public.rag_stats(p_chat_id bigint)
returns table (
  sources bigint,
  ready_sources bigint,
  chunks bigint,
  embedded_chunks bigint,
  total_chars bigint
)
language plpgsql
stable
as $$
declare
  has_vec boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'rag_chunks' and column_name = 'embedding'
  ) into has_vec;

  if has_vec then
    return query execute
      'select (select count(*) from public.rag_sources where chat_id = $1),
              (select count(*) from public.rag_sources where chat_id = $1 and status = ''ready''),
              (select count(*) from public.rag_chunks where chat_id = $1),
              (select count(*) from public.rag_chunks where chat_id = $1 and embedding is not null),
              (select coalesce(sum(char_count), 0)::bigint from public.rag_sources where chat_id = $1)'
      using p_chat_id;
  else
    return query
      select (select count(*) from public.rag_sources where chat_id = p_chat_id),
             (select count(*) from public.rag_sources where chat_id = p_chat_id and status = 'ready'),
             (select count(*) from public.rag_chunks where chat_id = p_chat_id),
             0::bigint,
             (select coalesce(sum(char_count), 0)::bigint from public.rag_sources where chat_id = p_chat_id);
  end if;
end;
$$;


-- ===== Original migration 012_rag_vector_search.sql =====
-- Phase 11 — step 3 of 6: semantic (vector) search + hybrid ranking.
-- Requires the pgvector extension. If `create extension vector` fails on your
-- database, skip this file: the bot automatically falls back to keyword search.
--
-- Embedding model: Gemini `gemini-embedding-001` at 768 dimensions (RAG_EMBED_DIM=768).
-- If you ever change the dimension you must re-embed everything: drop the column and re-ingest.

create extension if not exists vector;

alter table public.rag_chunks add column if not exists embedding vector(768);

-- HNSW = fast approximate nearest neighbour, no training step, fine for small and mid corpora.
create index if not exists rag_chunks_embedding_hnsw
  on public.rag_chunks using hnsw (embedding vector_cosine_ops);

-- Hybrid search = semantic ranking + keyword ranking, merged with Reciprocal Rank Fusion (RRF).
-- Pass p_embedding = null to get keyword-only results from the same function.
create or replace function public.rag_hybrid_search(
  p_chat_id bigint,
  p_query text,
  p_embedding vector(768) default null,
  p_limit integer default 10,
  p_source_ids uuid[] default null,
  p_min_similarity double precision default 0.0
)
returns table (
  id uuid,
  source_id uuid,
  chunk_index integer,
  heading text,
  content text,
  source_title text,
  source_uri text,
  score double precision,
  lex_rank integer,
  sem_rank integer,
  similarity double precision
)
language sql
stable
as $$
  with params as (
    select greatest(1, least(coalesce(p_limit, 10), 50)) as lim,
           public.rag_or_tsquery(p_query) as tsq
  ),
  sem as (
    select c.id,
           (1 - (c.embedding <=> p_embedding))::double precision as sim,
           row_number() over (order by c.embedding <=> p_embedding) as rn
    from public.rag_chunks c, params
    where p_embedding is not null
      and c.chat_id = p_chat_id
      and c.embedding is not null
      and (p_source_ids is null or c.source_id = any(p_source_ids))
    order by c.embedding <=> p_embedding
    limit (select lim * 4 from params)
  ),
  lex as (
    select c.id,
           row_number() over (order by ts_rank_cd(c.fts, params.tsq) desc) as rn
    from public.rag_chunks c, params
    where params.tsq is not null
      and c.chat_id = p_chat_id
      and c.fts @@ params.tsq
      and (p_source_ids is null or c.source_id = any(p_source_ids))
    order by ts_rank_cd(c.fts, params.tsq) desc
    limit (select lim * 4 from params)
  ),
  fused as (
    select coalesce(sem.id, lex.id) as id,
           sem.rn as sem_rn, lex.rn as lex_rn, sem.sim as sim,
           coalesce(1.0 / (60 + sem.rn), 0) + coalesce(1.0 / (60 + lex.rn), 0) as rrf
    from sem
    full outer join lex on lex.id = sem.id
  )
  select c.id, c.source_id, c.chunk_index, c.heading, c.content,
         s.title, s.uri,
         f.rrf::double precision,
         f.lex_rn::integer,
         f.sem_rn::integer,
         f.sim
  from fused f
  join public.rag_chunks c on c.id = f.id
  join public.rag_sources s on s.id = c.source_id and s.status = 'ready'
  where f.sim is null or f.sim >= coalesce(p_min_similarity, 0.0) or f.lex_rn is not null
  order by f.rrf desc
  limit (select lim from params);
$$;


-- ===== Original migration 013_rag_observability.sql =====
-- Phase 11 — step 4 of 6: query log + feedback, so retrieval quality can be measured.
-- Stores the question, a truncated answer, and a compact trace. Never stores API keys.

create table if not exists public.rag_queries (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  question text not null check (char_length(question) <= 2000),
  answer text check (answer is null or char_length(answer) <= 6000),
  depth text not null default 'deep' check (depth in ('fast','deep')),
  iterations integer not null default 0,
  llm_calls integer not null default 0,
  retrieved_count integer not null default 0,
  used_chunk_ids uuid[] not null default '{}',
  used_web boolean not null default false,
  grounded boolean,
  confidence numeric(4,3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  latency_ms integer,
  trace jsonb not null default '[]'::jsonb,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists rag_queries_owner_idx on public.rag_queries(chat_id, created_at desc);

create table if not exists public.rag_feedback (
  id uuid primary key default gen_random_uuid(),
  query_id uuid not null references public.rag_queries(id) on delete cascade,
  chat_id bigint not null,
  rating smallint not null check (rating in (-1, 1)),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  constraint rag_feedback_one_per_query unique (query_id)
);
create index if not exists rag_feedback_owner_idx on public.rag_feedback(chat_id, created_at desc);

alter table public.rag_queries enable row level security;
alter table public.rag_feedback enable row level security;

-- Quality dashboard: run `select * from public.rag_quality_daily order by day desc;`
create or replace view public.rag_quality_daily as
select
  date_trunc('day', q.created_at)::date as day,
  q.chat_id,
  count(*) as queries,
  round(avg(q.latency_ms)) as avg_latency_ms,
  round(avg(q.llm_calls), 2) as avg_llm_calls,
  round(avg(q.iterations), 2) as avg_iterations,
  round(avg(q.confidence), 3) as avg_confidence,
  count(*) filter (where q.grounded is false) as ungrounded,
  count(*) filter (where q.used_web) as used_web,
  count(*) filter (where q.retrieved_count = 0) as empty_retrievals,
  count(f.id) filter (where f.rating = 1) as thumbs_up,
  count(f.id) filter (where f.rating = -1) as thumbs_down
from public.rag_queries q
left join public.rag_feedback f on f.query_id = q.id
group by 1, 2;

-- Chunks that keep appearing in answers rated thumbs-down: candidates for cleanup.
create or replace view public.rag_suspect_chunks as
select c.id as chunk_id, c.source_id, s.title, left(c.content, 160) as preview,
       count(*) as bad_answers
from public.rag_queries q
join public.rag_feedback f on f.query_id = q.id and f.rating = -1
join lateral unnest(q.used_chunk_ids) as u(chunk_id) on true
join public.rag_chunks c on c.id = u.chunk_id
join public.rag_sources s on s.id = c.source_id
group by c.id, c.source_id, s.title, c.content
order by bad_answers desc;


-- ===== Original migration 014_rag_security.sql =====
-- Phase 11 — step 5 of 6: lock the RAG objects to the server-side admin key.
-- RLS is already enabled (no policies = no access for anon/authenticated roles).
-- Also stop those roles from calling the search functions directly.

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.rag_sources, public.rag_chunks, public.rag_queries, public.rag_feedback from %I', r);
      execute format('revoke all on public.rag_quality_daily, public.rag_suspect_chunks from %I', r);
      execute format('revoke execute on function public.rag_or_tsquery(text) from %I', r);
      execute format('revoke execute on function public.rag_search_fts(bigint, text, integer, uuid[]) from %I', r);
      execute format('revoke execute on function public.rag_neighbors(bigint, uuid[], integer) from %I', r);
      execute format('revoke execute on function public.rag_stats(bigint) from %I', r);
    end if;
  end loop;

  -- The hybrid function only exists when step 012 (pgvector) was applied.
  if to_regprocedure('public.rag_hybrid_search(bigint, text, vector, integer, uuid[], double precision)') is not null then
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke execute on function public.rag_hybrid_search(bigint, text, vector, integer, uuid[], double precision) from %I', r);
      end if;
    end loop;
  end if;
end
$$;


-- ===== Original migration 015_rag_maintenance.sql =====
-- Phase 11 — step 6 of 6: housekeeping helpers. Safe to run any time.

-- Keep the query log small. Example: select public.rag_prune_queries(90);
create or replace function public.rag_prune_queries(p_keep_days integer default 90)
returns integer
language plpgsql
as $$
declare
  removed integer;
begin
  delete from public.rag_queries
  where created_at < now() - make_interval(days => greatest(7, coalesce(p_keep_days, 90)));
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- Keep rag_sources.chunk_count honest after bulk edits. Example: select public.rag_recount_chunks();
create or replace function public.rag_recount_chunks()
returns integer
language plpgsql
as $$
declare
  touched integer;
begin
  update public.rag_sources s
     set chunk_count = coalesce(x.n, 0), updated_at = now()
    from (
      select s2.id, (select count(*) from public.rag_chunks c where c.source_id = s2.id) as n
      from public.rag_sources s2
    ) x
   where x.id = s.id and s.chunk_count is distinct from coalesce(x.n, 0);
  get diagnostics touched = row_count;
  return touched;
end;
$$;

-- Sources stuck in "processing" (for example the bot restarted mid-ingest) are marked failed
-- so the owner can see and re-add them. Example: select public.rag_fail_stuck_sources(30);
create or replace function public.rag_fail_stuck_sources(p_older_than_minutes integer default 30)
returns integer
language plpgsql
as $$
declare
  touched integer;
begin
  update public.rag_sources
     set status = 'failed', last_error = 'Indexing did not finish (interrupted).', updated_at = now()
   where status = 'processing'
     and created_at < now() - make_interval(mins => greatest(5, coalesce(p_older_than_minutes, 30)));
  get diagnostics touched = row_count;
  return touched;
end;
$$;


-- ===== Original migration 016_agent_settings.sql =====
-- Phase 12: small key/value store for bot-wide settings that the owner changes from Telegram
-- (currently: which AI provider is primary — gemini, openrouter or sensenova).
-- No secrets belong here; API keys stay in environment variables.
create table if not exists public.agent_settings (
  key text primary key check (char_length(key) between 1 and 80),
  value text not null check (char_length(value) <= 500),
  updated_at timestamptz not null default now()
);
alter table public.agent_settings enable row level security;
