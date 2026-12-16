-- 現金売上の二重登録の再発防止（2026-12-16）。本番の定義に引き継ぎの処理を足したもの
CREATE OR REPLACE FUNCTION public.settle_ext_upsert(p_store text, p_month text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k text; src text := left(btrim(coalesce(p->>'sourceKey','')), 200); amt numeric := public.settle_amount(p->>'amount');
  why text; locked_old text; old_month text; l public.settle_lines; prev text := btrim(coalesce(p->>'previousStore','')); updated boolean := false;
begin
  perform public.settle_require_live();
  if coalesce(p_month,'') !~ '^\d{4}-(0[1-9]|1[0-2])$' then return jsonb_build_object('ok', false, 'error', '年月が不正です'); end if;
  if btrim(coalesce(p->>'item','')) = '' then return jsonb_build_object('ok', false, 'error', '費目名（item）が空です'); end if;
  if amt is null or amt < 0 then return jsonb_build_object('ok', false, 'error', '金額が不正です'); end if;
  if src = '' then return jsonb_build_object('ok', false, 'error', 'sourceKey（冪等キー）が空です'); end if;
  k := public.settle_key_of(p_store);
  perform pg_advisory_xact_lock(hashtext('settle:' || k));
  why := public.settle_frozen_reason(k, p_month);
  if why is not null then
    return jsonb_build_object('ok', false, 'locked', true, 'error', why || '請求書の側からは追加・変更できません。必要な場合は精算ダッシュボードで入力してください。');
  end if;
  -- 同じ明細が、確定済みの別の月・別の店舗に入っている場合も止める（移し替えると二重や消し漏れになる）
  select string_agg(distinct x.month, '・') into locked_old from public.settle_lines x
   where x.ext_ref = src and x.deleted_at is null and not (x.store_key = k and x.month = p_month)
     and public.settle_frozen_reason(x.store_key, x.month) is not null;
  if locked_old is not null then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'この明細は ' || locked_old || '分（発行済みまたは振込済み）に登録されているため移せません。精算ダッシュボードで確認してください。');
  end if;
  select * into l from public.settle_lines where store_key = k and month = p_month and ext_ref = src and deleted_at is null order by id limit 1;
  -- 2026-12-16: 現金売上は、レジの取り込みで先に入った行（連携元なし）があればそれを引き継ぐ（二重にしない）
  if l.id is null and p->>'kubun' = '売上' and btrim(p->>'item') ~ '^([0-9]+月)?現金売上(売上)?$' then
    select * into l from public.settle_lines x where x.store_key = k and x.month = p_month and x.deleted_at is null and x.ext_ref is null
       and x.kubun = '売上' and btrim(x.item) ~ '^([0-9]+月)?現金売上(売上)?$' order by x.id limit 1;
  end if;
  if l.id is not null then
    update public.settle_lines set kubun = coalesce(nullif(p->>'kubun',''),'変動費'), item = btrim(p->>'item'), amount = amt,
      tax = coalesce(nullif(p->>'tax',''),'10%'), account = coalesce(p->>'account',''), sub_account = coalesce(p->>'subAccount',''),
      note = coalesce(p->>'note',''), ext_ref = src, updated_at = now() where id = l.id;
    updated := true;
  else
    perform public.settle_insert_line(k, p_month, p || jsonb_build_object('extRef', src), '自動連携（A-8/A-10）');
  end if;
  for old_month in select distinct month from public.settle_lines where store_key = k and ext_ref = src and deleted_at is null and month <> p_month loop
    perform public.settle_ext_remove(p_store, old_month, src);
  end loop;
  if prev <> '' and prev <> p_store then perform public.settle_ext_remove(prev, p_month, src); end if;
  perform public.settle_log(jsonb_build_object('name','自動連携'), '外部明細の登録', k, p_month, to_jsonb(l), p);
  return jsonb_build_object('ok', true, 'updated', updated);
end $function$;
