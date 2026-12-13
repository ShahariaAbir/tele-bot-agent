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
