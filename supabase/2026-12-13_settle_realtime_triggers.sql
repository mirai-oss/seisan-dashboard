-- 2026-12-13 担当C: 精算ダッシュボードのリアルタイム更新（管理ボード19番）。担当Fの ns_rt_attach を使う。
-- 文単位・中身のない合図（話題 ns:settle）。一括取り込みでも1文1回。合図の失敗で元の保存は止まらない。
-- 実行前に予行演習: begin; … rollback; で確認 → 社長OK → 適用 → トリガー数を確認。
begin;
select public.ns_rt_attach('public.settle_payment_events','ns:settle');   -- 振込管理の操作履歴
select public.ns_rt_attach('public.settle_lines','ns:settle');            -- 明細
select public.ns_rt_attach('public.settle_issue_logs','ns:settle');       -- 発行の記録
select public.ns_rt_attach('public.settle_recurring_items','ns:settle');  -- 毎月の固定費
select public.ns_rt_attach('public.settle_store_periods','ns:settle');    -- 委託先の期間設定
commit;
