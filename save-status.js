/* ============================================================
   登録・変更・削除・アップロードの「処理中」と「完了」を画面の中央に出す共通部品（担当F 2026-11-30）
   使い方: ページの本体のスクリプトより前に、このファイル（save-status.js）を読み込む行を1つ足すだけ。
   - Supabase への書き込み（表の追加・変更・削除、ファイルの保存、登録系の関数）を見張る。読むだけの通信は出さない。
   - ページ固有の登録の関数は window.NS_SAVE_RPCS = ["関数名"]、Edge Function は
     window.NS_SAVE_FUNCTIONS = { "関数名": ["書き込む op や action"] } を読み込みの前に定義する。
   - 画面の裏で自動で行う書き込み（通知の既読など）は出さない。ページ固有に外すときは、読み込みの前に
     window.NS_SAVE_IGNORE_TABLES = ["表の名前"]; を定義する。
   - 変更・削除が0件（権限がない等）のときは「保存されませんでした」と知らせる。
   - 通信や画面の動きは変えない（表の変更・削除で件数を返すよう Prefer を足すだけ）。
   精算ダッシュボード用の写し（原本は ns-portal の save-status.js・2026-11-30）。足した点:
   Edge Function の本体の fn も見る／応答が 200 でも ok:false なら「できませんでした」と理由を出す。
   ============================================================ */
(function () {
  if (window.__nsSaveStatus || !window.fetch) return;
  window.__nsSaveStatus = true;
  var rawFetch = window.fetch.bind(window);
  var IGNORE = ["hq_notifications", "report_feedback_seen", "audit_logs"].concat(window.NS_SAVE_IGNORE_TABLES || []);
  var WRITE_RPC = /^(smv2_)?(add|set|update|close|correct|end|register|save|submit|review|create|delete)_|_(submit|review|save)(_|$)/;
  var EXTRA_RPC = window.NS_SAVE_RPCS || [], FUNCTIONS = window.NS_SAVE_FUNCTIONS || {};
  var pending = 0, batch = null, timer = null, hideTimer = null, box = null;

  function classify(url, method, body) {
    if (!/^(POST|PUT|PATCH|DELETE)$/.test(method) || url.indexOf(".supabase.co/") < 0) return null;
    var path = url.split("?")[0], m;
    if ((m = path.match(/\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/))) return WRITE_RPC.test(m[1]) || EXTRA_RPC.indexOf(m[1]) >= 0 ? "save" : null;
    if ((m = path.match(/\/functions\/v1\/([A-Za-z0-9_-]+)$/))) {
      var ops = FUNCTIONS[m[1]]; if (!ops || typeof body !== "string") return null;
      try {
        var j = JSON.parse(body), op = j.op || j.action || j.fn;
        if (ops.indexOf(op) < 0) return null;
        return /delete/i.test(op) ? "delete" : /upload/i.test(op) ? "upload" : "save";
      } catch (_) { return null; }
    }
    if ((m = path.match(/\/rest\/v1\/([A-Za-z0-9_]+)$/))) return IGNORE.indexOf(m[1]) >= 0 ? null : (method === "DELETE" ? "delete" : "save");
    if (path.indexOf("/storage/v1/object/") >= 0) {
      if (/\/storage\/v1\/object\/(sign|list)\//.test(path)) return null;
      return method === "DELETE" ? "delete" : "upload";
    }
    if (method === "PUT" && /\/auth\/v1\/user$/.test(path)) return "save"; // パスワードの設定・変更
    return null;
  }

  function style() {
    if (document.getElementById("ns-save-style")) return;
    var s = document.createElement("style"); s.id = "ns-save-style";
    s.textContent = ".nsv{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;background:rgba(0,0,0,.4)}" +
      ".nsv.done{background:transparent;pointer-events:none}.nsv-box{pointer-events:auto;width:100%;max-width:320px;background:#fff;color:#1d2733;border:1px solid #e3e7ee;border-radius:16px;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,.3);font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Noto Sans JP',sans-serif}" +
      ".nsv-spin{width:40px;height:40px;margin:0 auto;border-radius:50%;border:4px solid #e3e7ee;border-top-color:#1f5fbf;animation:nsvspin 1s linear infinite}@keyframes nsvspin{to{transform:rotate(360deg)}}" +
      ".nsv-mark{width:48px;height:48px;margin:0 auto;border-radius:50%;line-height:48px;font-size:26px;background:#e9f6ef;color:#2e8b57}.nsv-mark.ng{background:#fdecec;color:#d64545}" +
      ".nsv-t{margin-top:12px;font-size:15px;font-weight:700}.nsv-n{margin-top:6px;font-size:12px;color:#67748a;line-height:1.6}" +
      ".nsv-box button{margin-top:14px;width:100%;padding:10px;border:none;border-radius:8px;background:#1f5fbf;color:#fff;font-size:15px;font-weight:700;cursor:pointer}";
    (document.head || document.documentElement).appendChild(s);
  }
  function hide() { clearTimeout(hideTimer); if (box) { box.remove(); box = null; } }
  function show(phase, label, note) {
    if (!document.body) return;
    style(); hide();
    box = document.createElement("div");
    box.className = "nsv" + (phase === "done" ? " done" : "");
    box.setAttribute("role", phase === "done" ? "status" : "alertdialog");
    box.setAttribute("aria-live", "assertive");
    var inner = document.createElement("div"); inner.className = "nsv-box";
    var add = function (cls, text) { var d = document.createElement("div"); d.className = cls; d.textContent = text || ""; inner.appendChild(d); };
    if (phase === "busy") add("nsv-spin"); else add("nsv-mark" + (phase === "error" ? " ng" : ""), phase === "done" ? "✓" : "✕");
    add("nsv-t", label);
    if (phase === "busy") add("nsv-n", "このまま少しお待ちください");
    if (note) add("nsv-n", note);
    if (phase !== "busy") { var b = document.createElement("button"); b.type = "button"; b.textContent = "OK"; b.onclick = hide; inner.appendChild(b); }
    box.appendChild(inner); document.body.appendChild(box);
    if (phase === "done") hideTimer = setTimeout(hide, 2500);
  }

  function finish() {
    var b = batch; batch = null; timer = null;
    if (!b || !b.total) { hide(); return; }
    var onlyDelete = b.del === b.total, verb = onlyDelete ? "削除" : "保存";
    if (b.failed) show("error", (b.failed < b.total ? "一部が" : "") + verb + "できませんでした", (b.reason ? b.reason + " " : "") + (b.failed < b.total ? "もう一度登録する前に、一覧を確認してください。" : b.reason ? "" : "画面の表示や、入力内容を確認してください。"));
    else if (b.rowOps === b.total && b.empty === b.total) show("error", verb + "されませんでした", "権限がないか、対象がすでにありません。画面を再読み込みして確認してください。");
    else show("done", b.up === b.total ? "アップロードしました" : verb + "しました");
  }
  function begin(kind) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!batch) batch = { total: 0, failed: 0, del: 0, up: 0, rowOps: 0, empty: 0 };
    pending++; batch.total++; if (kind === "delete") batch.del++; if (kind === "upload") batch.up++;
    show("busy", kind === "upload" ? "アップロードしています…" : batch.del === batch.total ? "削除しています…" : "保存しています…");
  }
  /* skip=true: ログインの期限切れ（直後にやり直される）は数えない */
  function end(kind, ok, rowOp, empty, skip) {
    if (!batch) return;
    pending--;
    if (skip) { batch.total--; if (kind === "delete") batch.del--; if (kind === "upload") batch.up--; }
    else { if (!ok) batch.failed++; if (rowOp) { batch.rowOps++; if (empty) batch.empty++; } }
    if (pending > 0) return;
    timer = setTimeout(finish, 400);
  }

  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && (input.href || input.url)) || "";
    var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    var kind = classify(url, method, init && init.body);
    if (!kind) return rawFetch(input, init);
    // 1件を指定した変更・削除（id=eq.…）だけ件数を確かめる（まとめて消す操作は0件でも正しい）
    var rowOp = /\/rest\/v1\/(?!rpc\/)[^?]*\?(?:[^#]*&)?id=eq\./.test(url) && (method === "PATCH" || method === "DELETE");
    var options = init;
    if (rowOp) {
      var h = new Headers((init && init.headers) || {}), p = h.get("Prefer");
      if (!p || p.indexOf("count=") < 0) h.set("Prefer", p ? p + ",count=exact" : "count=exact");
      options = Object.assign({}, init, { headers: h });
    }
    begin(kind);
    var isFn = url.indexOf("/functions/v1/") >= 0;
    return rawFetch(input, options).then(function (res) {
      var empty = rowOp && /\/0$/.test(res.headers.get("content-range") || "");
      var done = function (j) {
        var bad = j && (j.ok === false ? j : j.result && j.result.ok === false ? j.result : null);
        if (bad && batch && res.status !== 401) batch.reason = String(bad.error || bad.message || "").slice(0, 200);
        end(kind, res.ok && !bad, rowOp, empty, res.status === 401);
        return res;
      };
      if (!isFn) return done(null);
      return res.clone().json().then(done, function () { return done(null); });
    }, function (e) { end(kind, false, rowOp, false, false); throw e; });
  };
})();
