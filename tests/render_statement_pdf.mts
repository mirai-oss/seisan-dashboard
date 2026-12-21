// 手元の試験: 架空の6形＋超長を PDF にして tests/out/ に書き、時間と欠け文字を表示する（Node 26・pdf-lib と fontkit は PARTS から読む）
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const PARTS = process.env.PDF_PARTS!;
const require = createRequire(PARTS + "/npm/");
const pdfLib = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const { renderStatementPdf } = await import("../supabase/functions/seisan-api/statement-pdf.ts");
const { SHAPES } = await import("./statement_pdf_fixtures.ts");
const fonts = { regular: new Uint8Array(readFileSync(PARTS + "/fonts/BIZUDPGothic-Regular.ttf")), bold: new Uint8Array(readFileSync(PARTS + "/fonts/BIZUDPGothic-Bold.ttf")) };
const out = process.env.OUT_DIR!; mkdirSync(out, { recursive: true });
let i = 0;
for (const [name, model] of Object.entries<any>(SHAPES)) {
  const t0 = performance.now(); const cpu0 = process.cpuUsage(); const m0 = process.memoryUsage().rss;
  try {
    const r = await renderStatementPdf(model, { pdfLib, fontkit, fonts, today: "2026/12/21" });
    const cpu = process.cpuUsage(cpu0);
    writeFileSync(`${out}/${String(++i).padStart(2, "0")}_${name.replace(/[^\w぀-ヿ一-鿿]/g, "_")}.pdf`, Buffer.from(r.b64, "base64"));
    console.log(`${name}\tpages=${r.pages}\tfit=k${r.fit.k}/pad${r.fit.padY}\twall=${Math.round(performance.now() - t0)}ms\tcpu=${Math.round((cpu.user + cpu.system) / 1000)}ms\tsize=${Math.round(r.b64.length * 0.75 / 1024)}KB\trss+${Math.round((process.memoryUsage().rss - m0) / 1048576)}MB`);
  } catch (e) { console.log(`${name}\tERROR ${(e as Error).message}`); }
}
