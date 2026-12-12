-- 2026-12-13 担当C: 委託先の入金コメント（管理ボード21番 段3）。委託先が現金の入れミスなどをコメントし、本部が返事・対応済みにする。
-- 表は RLS 有効・直接権限なし（画面から直接は読み書きできない）。委託先は seisan-api → サービスロール専用の関数、本部は _is_request_admin() の関数だけ。
-- 本文は信用しない入力（画面は必ず文字として出す）。委託先 500 字・本部 1000 字・委託先は 24 時間に 20 件まで。訂正・削除は作らない（書き足しで直す）。
-- 本部へはログインIDを出さない（表示名だけ）。Slack 通知・合図(ns:deposit)・本部の画面は担当A。戻し: 2026-12-13_settle_deposit_comments_ROLLBACK.sql
begin;

create table if not exists public.settle_deposit_comments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  comment_date date not null,
  side text not null check (side in ('client', 'hq')),
  parent_id uuid references public.settle_deposit_comments(id),   -- 本部の返事は、返事先の委託先コメントの id
  author_login text,                                               -- 委託先のログインID（本部には出さない）
  author_user uuid,                                                -- 本部の利用者
  author_name text not null,                                       -- 表示名
  body text not null check (char_length(body) between 1 and 1000),
  hq_seen_at timestamptz,
  resolved_at timestamptz, resolved_by text,
  created_at timestamptz not null default now()
);
create index if not exists settle_deposit_comments_store_date on public.settle_deposit_comments (store_id, comment_date);
create index if not exists settle_deposit_comments_login_at on public.settle_deposit_comments (author_login, created_at);
alter table public.settle_deposit_comments enable row level security;
revoke all on public.settle_deposit_comments from public, anon, authenticated;

-- ① 委託先の確認（settle_client_deposits と同じ条件。service_role だけ）。返す: status と ログインID・表示名・閲覧期間・担当店舗名
create or replace function public.settle_client_dep_ctx(p_token text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  v_hash text; v_login text; v_created timestamptz; a public.settle_accounts%rowtype; sw public.settle_deposit_access%rowtype;
  v_names text[]; v_today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(coalesce(p_token, '')) < 32 then return jsonb_build_object('status', 'auth'); end if;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  select s.login_id, s.created_at into v_login, v_created from public.settle_sessions s where s.token_hash = v_hash and s.expires_at > now();
  if v_login is null then return jsonb_build_object('status', 'auth'); end if;
  select * into a from public.settle_accounts x where x.login_id = v_login and x.enabled;
  if not found then return jsonb_build_object('status', 'auth'); end if;
  if a.role <> '委託先' then return jsonb_build_object('status', 'denied'); end if;
  select * into sw from public.settle_deposit_access x where x.login_id = a.login_id;
  if not found or not sw.enabled or v_today < sw.view_from or (sw.view_to is not null and v_today > sw.view_to) then return jsonb_build_object('status', 'denied'); end if;
  if not sw.personal_account_confirmed or a.pw_hash !~ '^pbkdf2\$[0-9]+\$[0-9a-f]+\$[0-9a-f]+$' then return jsonb_build_object('status', 'denied'); end if;
  if v_created < now() - interval '12 hours' then return jsonb_build_object('status', 'relogin'); end if;
  select array_agg(distinct public.settle_norm(x)) filter (where public.settle_norm(x) <> '') into v_names from regexp_split_to_table(coalesce(a.stores_raw, ''), '[,、，]') x;
  if v_names is null or '全店' = any (v_names) then return jsonb_build_object('status', 'denied'); end if;
  return jsonb_build_object('status', 'ok', 'login', a.login_id, 'name', coalesce(nullif(a.name, ''), a.login_id), 'from', sw.view_from, 'to', sw.view_to, 'names', to_jsonb(v_names));
end $$;
revoke all on function public.settle_client_dep_ctx(text) from public, anon, authenticated;
grant execute on function public.settle_client_dep_ctx(text) to service_role;

-- ② 委託先がコメントを書く（自店舗・見られる期間の中の日付だけ）
create or replace function public.settle_client_comment_add(p_token text, p_store text, p_date date, p_body text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare
  c jsonb; v_store uuid; v_body text := btrim(coalesce(p_body, '')); v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_from date; v_to date; v_id uuid; v_n int;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'forbidden' using errcode = '42501'; end if;
  c := public.settle_client_dep_ctx(p_token);
  if c->>'status' <> 'ok' then return jsonb_build_object('status', c->>'status'); end if;
  if char_length(v_body) < 1 or char_length(v_body) > 500 or p_date is null then return jsonb_build_object('status', 'bad'); end if;
  v_from := (c->>'from')::date; v_to := least(coalesce((c->>'to')::date, v_today), v_today);
  if p_date < v_from or p_date > v_to then return jsonb_build_object('status', 'denied'); end if;
  select st.store_id into v_store from public.settle_stores st
   where st.store_id is not null and public.settle_norm(st.name) = public.settle_norm(coalesce(p_store, ''))
     and public.settle_norm(st.name) in (select jsonb_array_elements_text(c->'names')) limit 1;
  if v_store is null then return jsonb_build_object('status', 'denied'); end if;
  perform pg_advisory_xact_lock(hashtext('settle_dep_comment|' || (c->>'login')));
  select count(*) into v_n from public.settle_deposit_comments x where x.author_login = c->>'login' and x.side = 'client' and x.created_at > now() - interval '24 hours';
  if v_n >= 20 then return jsonb_build_object('status', 'rate'); end if;
  insert into public.settle_deposit_comments (store_id, comment_date, side, author_login, author_name, body)
    values (v_store, p_date, 'client', c->>'login', c->>'name', v_body) returning id into v_id;
  insert into public.settle_audit (actor, action, month, after) values (c->>'login', '入金コメント', to_char(p_date, 'YYYY-MM'), jsonb_build_object('comment', v_id));   -- 本文は残さない
  return jsonb_build_object('status', 'ok', 'id', v_id);
end $$;
revoke all on function public.settle_client_comment_add(text, text, date, text) from public, anon, authenticated;
grant execute on function public.settle_client_comment_add(text, text, date, text) to service_role;

-- ③ 委託先が自店舗のコメントと本部の返事を読む（月ごと・見られる期間の中だけ）。本部の担当者名・ログインIDは出さない
create or replace function public.settle_client_comments(p_token text, p_month text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare c jsonb; v_m0 date; v_m1 date; v_from date; v_to date; v_today date := (now() at time zone 'Asia/Tokyo')::date; v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception '対象月の形式が不正です'; end if;
  c := public.settle_client_dep_ctx(p_token);
  if c->>'status' <> 'ok' then return jsonb_build_object('status', c->>'status'); end if;
  v_m0 := (p_month || '-01')::date; v_m1 := (v_m0 + interval '1 month - 1 day')::date;
  v_from := greatest(v_m0, (c->>'from')::date); v_to := least(v_m1, coalesce((c->>'to')::date, v_m1), v_today);
  with ss as (select distinct on (st.store_id) st.store_id, st.name from public.settle_stores st
               where st.store_id is not null and public.settle_norm(st.name) in (select jsonb_array_elements_text(c->'names')) order by st.store_id, st.sort_order),
  roots as (select x.*, ss.name as store_name from public.settle_deposit_comments x join ss on ss.store_id = x.store_id
             where x.side = 'client' and x.comment_date between v_from and v_to),
  replies as (select y.*, r.store_name from public.settle_deposit_comments y join roots r on r.id = y.parent_id where y.side = 'hq')
  select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'store', z.store_name, 'date', z.comment_date, 'side', z.side, 'body', z.body,
                                               'at', z.created_at, 'parent', z.parent_id, 'resolved', z.resolved_at is not null) order by z.created_at), '[]'::jsonb)
    into v_rows from (select id, store_name, comment_date, side, body, created_at, parent_id, resolved_at from roots
                      union all select id, store_name, comment_date, side, body, created_at, parent_id, resolved_at from replies) z;
  return jsonb_build_object('status', 'ok', 'month', p_month, 'comments', v_rows);
end $$;
revoke all on function public.settle_client_comments(text, text) from public, anon, authenticated;
grant execute on function public.settle_client_comments(text, text) to service_role;

-- ④ 本部（社長・本部・マスター＝_is_request_admin）: 一覧（既定は未対応）。委託先のログインIDは返さない
create or replace function public.dep_comment_list(p_only_open boolean default true, p_limit int default 100) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v jsonb;
begin
  if not public._is_request_admin() then raise exception '権限がありません'; end if;
  select coalesce(jsonb_agg(t order by t.created_at desc), '[]'::jsonb) into v from (
    select r.id, r.store_id, s.name as store, r.comment_date as date, r.author_name, r.body, r.created_at, r.hq_seen_at, r.resolved_at,
           (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'body', y.body, 'by', y.author_name, 'at', y.created_at) order by y.created_at), '[]'::jsonb)
              from public.settle_deposit_comments y where y.parent_id = r.id and y.side = 'hq') as replies
      from public.settle_deposit_comments r join public.stores s on s.id = r.store_id
     where r.side = 'client' and (not p_only_open or r.resolved_at is null)
     order by r.created_at desc limit greatest(1, least(coalesce(p_limit, 100), 500))) t;
  return v;
end $$;

-- ⑤ 本部が返事を書く（委託先に見える）
create or replace function public.dep_comment_reply(p_parent uuid, p_body text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare r public.settle_deposit_comments%rowtype; v_body text := btrim(coalesce(p_body, '')); v_name text; v_id uuid;
begin
  if not public._is_request_admin() then raise exception '権限がありません'; end if;
  if char_length(v_body) < 1 or char_length(v_body) > 1000 then raise exception '返事は1〜1000文字で入力してください'; end if;
  select * into r from public.settle_deposit_comments where id = p_parent and side = 'client';
  if not found then raise exception '返事先のコメントが見つかりません'; end if;
  select coalesce(nullif(u.name, ''), '本部') into v_name from public.users u where u.id = auth.uid();
  insert into public.settle_deposit_comments (store_id, comment_date, side, parent_id, author_user, author_name, body)
    values (r.store_id, r.comment_date, 'hq', p_parent, auth.uid(), coalesce(v_name, '本部'), v_body) returning id into v_id;
  update public.settle_deposit_comments set hq_seen_at = coalesce(hq_seen_at, now()) where id = p_parent;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- ⑥ 本部が対応済みにする／戻す
create or replace function public.dep_comment_resolve(p_id uuid, p_resolved boolean default true) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v_name text;
begin
  if not public._is_request_admin() then raise exception '権限がありません'; end if;
  select coalesce(nullif(u.name, ''), '本部') into v_name from public.users u where u.id = auth.uid();
  update public.settle_deposit_comments set resolved_at = case when p_resolved then now() else null end,
         resolved_by = case when p_resolved then v_name else null end, hq_seen_at = coalesce(hq_seen_at, now())
   where id = p_id and side = 'client';
  if not found then raise exception 'コメントが見つかりません'; end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.dep_comment_list(boolean, int), public.dep_comment_reply(uuid, text), public.dep_comment_resolve(uuid, boolean) from public, anon;
grant execute on function public.dep_comment_list(boolean, int), public.dep_comment_reply(uuid, text), public.dep_comment_resolve(uuid, boolean) to authenticated;
commit;
