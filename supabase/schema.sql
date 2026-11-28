-- Schema do JobHunter Auto. Rode inteiro no Supabase: SQL Editor > New query > Run.

-- ========== TABELAS ==========
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  subscription_active boolean not null default false,
  plan_type text,
  created_at timestamptz not null default now()
);

create table if not exists public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  file_url text not null,  -- caminho no bucket "resumes" (ex.: <user_id>/1700000000.pdf)
  uploaded_at timestamptz not null default now()
);

create table if not exists public.job_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  n8n_job_id text,
  status text not null default 'started',
  keywords text,
  created_at timestamptz not null default now()
);

create index if not exists resumes_user_idx on public.resumes (user_id, uploaded_at desc);
create index if not exists job_runs_user_idx on public.job_runs (user_id, created_at desc);

-- ========== PERFIL AUTOMÁTICO AO CADASTRAR ==========
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email);
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ========== RLS ==========
alter table public.profiles enable row level security;
alter table public.resumes  enable row level security;
alter table public.job_runs enable row level security;

-- profiles: usuário só LÊ o próprio perfil. Sem policy de update/insert:
-- somente o servidor (service role, via webhook) altera subscription_active.
create policy "profiles: ler o próprio" on public.profiles
  for select using (auth.uid() = id);

create policy "resumes: ler os próprios" on public.resumes
  for select using (auth.uid() = user_id);
create policy "resumes: inserir os próprios" on public.resumes
  for insert with check (auth.uid() = user_id);

-- job_runs: usuário só lê; a gravação é feita pelo servidor (service role).
create policy "job_runs: ler os próprios" on public.job_runs
  for select using (auth.uid() = user_id);

-- ========== STORAGE (bucket privado "resumes") ==========
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('resumes', 'resumes', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

-- Cada usuário só acessa a pasta com o próprio user_id.
create policy "resumes bucket: upload na própria pasta" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "resumes bucket: ler a própria pasta" on storage.objects
  for select to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);
