-- 戻し: 付けたトリガーを外す（名前は ns_rt_ + md5(表名|話題) の先頭12桁。下で一覧を出して外す）。
select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid
 where t.tgname like 'ns_rt_%' and c.relname in ('settle_payment_events','settle_lines','settle_issue_logs','settle_recurring_items','settle_store_periods');
-- 出た名前ごとに: drop trigger <tgname> on public.<relname>;
