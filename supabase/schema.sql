-- Supabase schema for mdhakara-proxy (free tier)
-- Run in: Supabase Dashboard -> SQL Editor -> paste -> Run.
-- Tables use service-role access only (the proxy uses SUPABASE_SERVICE_KEY).

-- 1) AI key pool (admin adds keys from the admin page; secrets live ONLY here)
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('groq','gemini','openrouter')),
  model text not null,
  key text not null,
  label text,
  daily_limit int,
  enabled boolean not null default true,
  usage_count int not null default 0,
  created_at timestamptz not null default now()
);

-- 2) Students (synced from the app's login; group is 1-4 ONLY)
create table if not exists students (
  id text primary key,
  name text,
  group_no text not null check (group_no in ('1','2','3','4')),
  created_at timestamptz not null default now()
);

-- 3) Chat history (optional; the proxy saves every chat exchange)
create table if not exists chat_messages (
  id uuid primary key default gen_random_uuid(),
  student_id text not null,
  lesson_id text,
  role text not null check (role in ('user','assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

-- 4) Per-student daily quota (chat 30 / explain 20 / summarize 10 / generate 10)
create table if not exists chat_quota (
  student_id text not null,
  kind text not null check (kind in ('chat','explain','summarize','generate')),
  day date not null,
  used int not null default 0,
  primary key (student_id, kind, day)
);

-- 5) Community posts: room = 'general' or 'group:1'..'group:4'
create table if not exists community_posts (
  id uuid primary key default gen_random_uuid(),
  student_id text not null,
  name text not null default 'طالب',
  group_no text not null check (group_no in ('1','2','3','4')),
  room text not null,
  text text not null,
  likes int not null default 0,
  created_at timestamptz not null default now()
);

-- 6) Shared summaries + star ratings
create table if not exists summaries (
  id uuid primary key default gen_random_uuid(),
  student_id text not null,
  name text not null default 'طالب',
  group_no text not null check (group_no in ('1','2','3','4')),
  lesson_id text not null,
  title text not null,
  text text not null,
  created_at timestamptz not null default now()
);

create table if not exists summary_ratings (
  summary_id uuid not null references summaries(id) on delete cascade,
  student_id text not null,
  stars int not null check (stars between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (summary_id, student_id)
);

-- 7) Usage log (one row per AI call)
create table if not exists usage_log (
  id uuid primary key default gen_random_uuid(),
  api_key_id uuid references api_keys(id) on delete set null,
  tokens int not null default 0,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);

-- Helpers
create or replace function bump_key_usage(p_key_id uuid)
returns void language sql as $$
  update api_keys set usage_count = usage_count + 1 where id = p_key_id;
$$;

create or replace function like_post(p_post_id uuid)
returns void language sql as $$
  update community_posts set likes = likes + 1 where id = p_post_id;
$$;

-- 8) Admin notifications (server-backed; APK polls GET /api/notifications)
-- target_type: 'all' = whole batch, 'group' = one group (1-4), 'student' = one student ID.
create table if not exists app_notifications (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  target_type text not null check (target_type in ('all','group','student')),
  target_group text check (target_group is null or target_group in ('1','2','3','4')),
  target_student_id text,
  created_by text not null default 'admin',
  created_at timestamptz not null default now()
);
create index if not exists app_notifications_created_idx on app_notifications (created_at desc);

-- 9) FCM device tokens (real push outside the app)
-- One row per device. The APK registers its token on login and refreshes
-- it when Firebase rotates it. Invalid/expired tokens are deleted by
-- POST /api/admin/notify when FCM reports them as not registered.
create table if not exists devices (
  student_id text not null,
  group_no text not null check (group_no in ('1','2','3','4')),
  fcm_token text not null,
  updated_at timestamptz not null default now(),
  primary key (student_id, fcm_token)
);
create index if not exists devices_group_idx on devices (group_no);

-- 10) Admin-assigned tasks (V12): ONLY the admin creates them (POST
-- /api/admin/tasks). target_type 'all' = whole batch, 'group' = one group
-- (1-4). Students read their own tasks with GET /api/tasks.
-- due_at is a timestamptz (date + time); null = no deadline.
create table if not exists admin_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  instructor_name text not null default '',
  target_type text not null check (target_type in ('all','group')),
  target_group text check (target_group is null or target_group in ('1','2','3','4')),
  due_at timestamptz,
  created_by text not null default 'admin',
  created_at timestamptz not null default now()
);
create index if not exists admin_tasks_created_idx on admin_tasks (created_at desc);

-- 11) Shared Study Rooms (V20): max 6 students per room. Rooms with no
-- activity for 2 hours are auto-closed (lazy check in the proxy on access).
-- Run this whole §11 block in the Supabase SQL Editor (project Mozakra)
-- before using rooms in the APK, or the /api/rooms endpoints return 500.
create table if not exists study_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  subject text not null,
  lesson_id text not null,
  lesson_title text not null default '',
  host_id text not null,
  host_name text not null default 'طالب',
  status text not null default 'open' check (status in ('open','closed')),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists study_rooms_code_idx on study_rooms (code);
create index if not exists study_rooms_activity_idx on study_rooms (last_activity_at desc);

create table if not exists room_members (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references study_rooms(id) on delete cascade,
  student_id text not null,
  name text not null default 'طالب',
  group_no text not null check (group_no in ('1','2','3','4')),
  role text not null default 'member' check (role in ('host','member')),
  muted boolean not null default false,
  hand_raised boolean not null default false,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (room_id, student_id)
);
create index if not exists room_members_room_idx on room_members (room_id);

create table if not exists room_notes (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references study_rooms(id) on delete cascade,
  student_id text not null,
  name text not null default 'طالب',
  text text not null,
  pinned boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists room_notes_room_idx on room_notes (room_id, created_at desc);

create table if not exists room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references study_rooms(id) on delete cascade,
  student_id text not null,
  name text not null default 'طالب',
  text text not null,
  created_at timestamptz not null default now()
);
create index if not exists room_messages_room_idx on room_messages (room_id, created_at desc);

create table if not exists room_quiz_sessions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references study_rooms(id) on delete cascade,
  lesson_id text not null,
  status text not null default 'active' check (status in ('active','finished')),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists room_quiz_sessions_room_idx on room_quiz_sessions (room_id, started_at desc);

create table if not exists room_quiz_answers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references room_quiz_sessions(id) on delete cascade,
  student_id text not null,
  name text not null default 'طالب',
  question_idx int not null,
  question_text text not null default '',
  answer int not null,
  correct_answer int not null,
  correct boolean not null,
  why text not null default '',
  created_at timestamptz not null default now(),
  unique (session_id, student_id, question_idx)
);
create index if not exists room_quiz_answers_session_idx on room_quiz_answers (session_id);

create table if not exists room_ai_questions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references study_rooms(id) on delete cascade,
  student_id text not null,
  name text not null default 'طالب',
  question text not null,
  answer text not null,
  created_at timestamptz not null default now()
);
create index if not exists room_ai_questions_room_idx on room_ai_questions (room_id, created_at desc);

-- One Pomodoro state row per room (study 25 / break 5 / idle).
create table if not exists room_pomodoro (
  room_id uuid primary key references study_rooms(id) on delete cascade,
  mode text not null default 'idle' check (mode in ('idle','study','break')),
  ends_at timestamptz,
  started_by text not null default '',
  updated_at timestamptz not null default now()
);
