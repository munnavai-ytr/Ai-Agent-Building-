-- Supabase SQL Schema for AI App Builder
-- Run this in your Supabase SQL Editor to create the required tables.

create table if not exists public.projects (
  id text primary key,
  title text not null default 'Untitled App',
  framework text not null default 'html',
  prompt text not null default '',
  summary text,
  design_style text,
  features jsonb default '[]'::jsonb,
  status text not null default 'idle',
  phase_text text not null default '',
  error_message text,
  failed_action jsonb,
  preview_key integer not null default 1,
  active_file text,
  pinned boolean not null default false,
  pinned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_projects_pinned_updated
  on public.projects (pinned desc, pinned_at desc nulls last, updated_at desc);

create table if not exists public.project_steps (
  id text primary key,
  project_id text not null references public.projects(id) on delete cascade,
  step_index integer not null,
  title text not null,
  goal text not null,
  files jsonb not null default '[]'::jsonb,
  status text not null default 'pending'
);

create index if not exists idx_project_steps_project_id
  on public.project_steps (project_id, step_index asc);

create table if not exists public.project_files (
  id text primary key,
  project_id text not null references public.projects(id) on delete cascade,
  path text not null,
  content text not null default '',
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_files_project_id
  on public.project_files (project_id);

create table if not exists public.project_messages (
  id text primary key,
  project_id text not null references public.projects(id) on delete cascade,
  role text not null,
  text text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_project_messages_project_id
  on public.project_messages (project_id, created_at asc);

-- Enable Row Level Security with permissive policies for anon REST API usage
alter table public.projects enable row level security;
alter table public.project_steps enable row level security;
alter table public.project_files enable row level security;
alter table public.project_messages enable row level security;

drop policy if exists "Allow anon access to projects" on public.projects;
create policy "Allow anon access to projects" on public.projects for all using (true) with check (true);

drop policy if exists "Allow anon access to project_steps" on public.project_steps;
create policy "Allow anon access to project_steps" on public.project_steps for all using (true) with check (true);

drop policy if exists "Allow anon access to project_files" on public.project_files;
create policy "Allow anon access to project_files" on public.project_files for all using (true) with check (true);

drop policy if exists "Allow anon access to project_messages" on public.project_messages;
create policy "Allow anon access to project_messages" on public.project_messages for all using (true) with check (true);
