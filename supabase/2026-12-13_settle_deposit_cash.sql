-- 2026-12-13 担当C: 委託先「入金」タブに 現金売上・差額・累計未入金 を足す（管理ボード21番 段2）。担当Aと合意済みの計算:
--   入金額・現金売上・日別差額 = 本部の入金管理と同じ kd_deposit_daily_v（差額=現金売上−入金額・レジ金差異は混ぜない）
--   累計未入金 = 月初繰越(kd_deposit_carry_v.carry) + 日別差額の累計。月の途中から見られる契約のときは出さない(null)
--   返すのは 日付・現金売上・入金額・差額・累計・件数・状態 だけ（明細entries・口座・メモ・レジ金差異は返さない）。店舗はサーバー側がアカウントから決める。
-- 画面側は「本部の調整前」と注記する。戻し: 2026-12-13_settle_deposit_cash_ROLLBACK.sql（元の定義）
begin;
CREATE OR REPLACE FUNCTION public.settle_client_deposits(p_token text, p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_hash text; v_login text; v_created timestamptz;
  a public.settle_accounts%rowtype;
  sw public.settle_deposit_access%rowtype;
  v_reason text; v_names text[]; v_stores jsonb; v_months jsonb; v_rows jsonb; v_n int; v_asof timestamptz;
  v_m0 date; v_m1 date; v_from date; v_to date; v_calls int;
begin
  -- Edge Function（サービスロール）以外からは、権限があっても動かない（二重の守り）
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception '対象月の形式が不正です';
  end if;

  -- ① トークン → セッション → アカウント（新しいセッションだけ。旧 GAS 時代の経路は見ない）
  if length(coalesce(p_token, '')) < 32 then return jsonb_build_object('status', 'auth'); end if;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  select s.login_id, s.created_at into v_login, v_created
    from public.settle_sessions s where s.token_hash = v_hash and s.expires_at > now();
  if v_login is null then return jsonb_build_object('status', 'auth'); end if;
  select * into a from public.settle_accounts x where x.login_id = v_login and x.enabled;
  if not found then return jsonb_build_object('status', 'auth'); end if;

  -- ② 役割・スイッチ・閲覧期間（理由は区別して返さない）
  if a.role <> '委託先' then return jsonb_build_object('status', 'denied'); end if;
  select * into sw from public.settle_deposit_access x where x.login_id = a.login_id;
  if not found or not sw.enabled or v_today < sw.view_from or (sw.view_to is not null and v_today > sw.view_to) then
    return jsonb_build_object('status', 'denied');
  end if;

  -- ③④ ON になっているのに条件を満たさない場合：返さず、本部が気づけるよう記録する（同じ理由は 10 分に 1 回だけ）
  if not sw.personal_account_confirmed then v_reason := 'shared_account_unconfirmed';
  elsif a.pw_hash !~ '^pbkdf2\$[0-9]+\$[0-9a-f]+\$[0-9a-f]+$' then v_reason := 'password_hash_not_pbkdf2';
  end if;
  if v_reason is not null then
    if not exists (select 1 from public.settle_audit x where x.actor = a.login_id and x.action = '入金閲覧(拒否)'
                    and x.after->>'reason' = v_reason and x.at > now() - interval '10 minutes') then
      insert into public.settle_audit (actor, action, month, after) values (a.login_id, '入金閲覧(拒否)', p_month, jsonb_build_object('reason', v_reason));
    end if;
    return jsonb_build_object('status', 'denied');
  end if;

  -- ⑤ セッションの発行から 12 時間以内
  if v_created < now() - interval '12 hours' then return jsonb_build_object('status', 'relogin'); end if;

  -- ⑦ 回数制限（ログイン ID ごとに、直近 1 時間で 60 回まで）
  perform pg_advisory_xact_lock(hashtext('settle_deposit_calls|' || a.login_id));
  delete from public.settle_deposit_calls where at < now() - interval '1 day';
  select count(*) into v_calls from public.settle_deposit_calls x where x.login_id = a.login_id and x.at > now() - interval '1 hour';
  if v_calls >= 60 then
    if not exists (select 1 from public.settle_audit x where x.actor = a.login_id and x.action = '入金閲覧(拒否)'
                    and x.after->>'reason' = 'rate_limited' and x.at > now() - interval '10 minutes') then
      insert into public.settle_audit (actor, action, month, after) values (a.login_id, '入金閲覧(拒否)', p_month, jsonb_build_object('reason', 'rate_limited'));
    end if;
    return jsonb_build_object('status', 'rate');
  end if;
  insert into public.settle_deposit_calls (login_id) values (a.login_id);

  -- ⑥ 担当店舗（空欄・「全店」を含む場合は空を返す）
  select array_agg(distinct public.settle_norm(x)) filter (where public.settle_norm(x) <> '')
    into v_names from regexp_split_to_table(coalesce(a.stores_raw, ''), '[,、，]') x;
  -- 閲覧できる月の一覧（閲覧期間 ∩ 今日まで。最大 60 か月）
  select coalesce(jsonb_agg(to_char(m, 'YYYY-MM') order by m desc), '[]'::jsonb) into v_months
    from generate_series(greatest(date_trunc('month', sw.view_from), date_trunc('month', least(coalesce(sw.view_to, v_today), v_today)) - interval '59 months')::date,
                         date_trunc('month', least(coalesce(sw.view_to, v_today), v_today))::date, interval '1 month') m
   where sw.view_from <= least(coalesce(sw.view_to, v_today), v_today);

  if v_names is null or '全店' = any (v_names) then
    insert into public.settle_audit (actor, action, month, after) values (a.login_id, '入金閲覧', p_month, jsonb_build_object('stores', '[]'::jsonb, 'rows', 0, 'note', 'no_assigned_stores'));
    return jsonb_build_object('status', 'ok', 'month', p_month, 'stores', '[]'::jsonb, 'months', v_months, 'rows', '[]'::jsonb, 'asOf', null);
  end if;

  -- 要求の月 ∩ 閲覧期間 ∩ 今日まで
  v_m0 := (p_month || '-01')::date;
  v_m1 := (v_m0 + interval '1 month - 1 day')::date;
  v_from := greatest(v_m0, sw.view_from);
  v_to := least(v_m1, coalesce(sw.view_to, v_m1), v_today);

  with ss as (  -- 担当店舗（正本の店舗 ID が分かっているものだけ。同じ店舗が複数あれば並び順の先頭 1 つ）
    select distinct on (st.store_id) st.store_id, st.name, st.sort_order
      from public.settle_stores st
     where st.store_id is not null and public.settle_norm(st.name) = any (v_names)
     order by st.store_id, st.sort_order
  ), mo as (  -- 月の初めから今日までの日別（累計の計算用。見られる期間より前の日も含めて足し上げる）
    select ss.store_id, ss.name, ss.sort_order, k.date as dt, k.cash_sales, k.deposit_amount, k.diff, k.deposit_count
      from ss join public.kd_deposit_daily_v k on k.store_id = ss.store_id
     where k.date between v_m0 and least(v_m1, v_today)
  ), cu as (
    select mo.*, coalesce(c.carry, 0) + sum(mo.diff) over (partition by mo.store_id order by mo.dt) as cum
      from mo left join public.kd_deposit_carry_v c on c.store_id = mo.store_id and c.year_month = p_month
  ), d as (  -- 本部の入金管理と同じ元（kd_deposit_daily_v）。差額=現金売上−入金額（レジ金差異は混ぜない）
    select cu.name, cu.sort_order, cu.dt as deposit_date, cu.cash_sales, cu.deposit_amount as amount, cu.diff,
           case when v_from = v_m0 then cu.cum else null end as cum,   -- 月の途中から見られる契約のときは累計を出さない（開始前の分が混ざるため）
           cu.deposit_count, coalesce(b.held_count, 0) as held_count, coalesce(b.new_count, 0) as new_count, b.last_changed_at
      from cu left join public.bank_deposit_daily(v_from, v_to) b on b.store_id = cu.store_id and b.deposit_date = cu.dt
     where v_from <= v_to and cu.dt between v_from and v_to and (cu.cash_sales <> 0 or cu.deposit_amount <> 0 or cu.deposit_count > 0)
  )
  select (select coalesce(jsonb_agg(ss.name order by ss.sort_order), '[]'::jsonb) from ss),
         (select coalesce(jsonb_agg(jsonb_build_object('store', d.name, 'date', d.deposit_date, 'amount', d.amount, 'count', d.deposit_count,
                                                       'cash', d.cash_sales, 'diff', d.diff, 'cum', d.cum,
                                                       'status', case when d.held_count + d.new_count > 0 then 'checking' else 'deposited' end)
                                    order by d.deposit_date, d.sort_order), '[]'::jsonb) from d),
         (select count(*) from d), (select max(d.last_changed_at) from d)
    into v_stores, v_rows, v_n, v_asof;

  -- 閲覧の記録（誰が・何月・どの店舗・何行。金額は残さない）
  insert into public.settle_audit (actor, action, month, after) values (a.login_id, '入金閲覧', p_month, jsonb_build_object('stores', v_stores, 'rows', v_n));
  return jsonb_build_object('status', 'ok', 'month', p_month, 'stores', v_stores, 'months', v_months, 'rows', v_rows, 'asOf', v_asof);
end $function$
;
commit;
