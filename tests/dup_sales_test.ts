import { dupSuspects } from '../supabase/functions/seisan-api/dashboard.ts';
const row = (id: number, item: string, amount: number, extra = {}) => ({ id, month: '2026-11', kubun: '売上', item, amount, tax: '10%', ...extra });
const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(JSON.stringify(a)); };
Deno.test('費目名が違う現金売上の二重を拾う', () => {
  eq(dupSuspects([row(1, '11月現金売上', 100), row(2, '現金売上売上', 100, { ext_ref: 'receivable:x:sales' })], () => false).length, 1);
});
Deno.test('金額が違っても現金売上が2行なら拾う', () => { eq(dupSuspects([row(1, '11月現金売上', 100), row(2, '現金売上売上', 120)], () => false).length, 1); });
Deno.test('別の売上・金額違いは拾わない', () => { eq(dupSuspects([row(1, '11月現金売上', 100), row(2, 'PayPay売上', 120)], () => false).length, 0); });
