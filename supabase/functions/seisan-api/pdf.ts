// 精算書PDFの作り方を切り替える入口【下書き・未配置】。index.ts の worker({type:"pdf"}) の呼び出し3か所は、ここ（makePdf）を呼ぶだけにする。
// 設定は1つ: 環境変数 SEISAN_PDF_ENGINE = "gas"（今のGAS・初期値）／"native"（この関数の中で作る）。
// "native" で失敗したときは、黙ってGASに戻さずエラーにする（GASの古い表記のPDFが混ざるのを防ぐため）。
//
// フォントは配置に含めない（Supabase の公式: 静的ファイルは --use-api では配置できず、サーバー側の取りまとめは5MBまで。フォント2つで約9.3MB）。
// 代わりに、非公開の Storage（既存の settle-files の fonts/）から最初の1回だけ読み、関数の中に覚えておく。
// 読んだ中身は、下の指紋（sha256）と照らして、違えばエラーにする（差し替え・壊れの防止）。
import * as auth from "./auth.ts";
import { renderStatementPdf, type Fonts } from "./statement-pdf.ts";

export type PdfModel = Record<string, unknown>;
type Worker = (job: Record<string, unknown>) => Promise<{ b64: string }>;

export const pdfEngine = () => (Deno.env.get("SEISAN_PDF_ENGINE") ?? "gas").trim().toLowerCase();

const FONT_BUCKET = "settle-files";
const FONTS = {
  regular: { path: "fonts/BIZUDPGothic-Regular.ttf", sha256: "258d7156c165f2ff774b6efee637c22c3b950de0d8a10e501137061bc8085d01" },
  bold: { path: "fonts/BIZUDPGothic-Bold.ttf", sha256: "30eba52fc837e8b62c97d4b82e6706583149fb7294e3712dd71a655eaea80a90" },
} as const;

const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function fetchFont(f: { path: string; sha256: string }): Promise<Uint8Array> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/${FONT_BUCKET}/${f.path}`, {
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
  });
  if (!res.ok) throw new Error(`フォントを読めません（${f.path}・${res.status}）`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (hexOf(await crypto.subtle.digest("SHA-256", bytes)) !== f.sha256) throw new Error(`フォントの中身が想定と違います（${f.path}）`);
  return bytes;
}

let fontsPromise: Promise<Fonts> | null = null;
const loadFonts = () => (fontsPromise ??= (async () => {
  const [regular, bold] = await Promise.all([fetchFont(FONTS.regular), fetchFont(FONTS.bold)]);
  return { regular, bold };
})().catch((e) => { fontsPromise = null; throw e; })); // 失敗は覚えない（次の呼び出しでやり直す）

export async function makePdf(worker: Worker, model: PdfModel): Promise<{ b64: string }> {
  const engine = pdfEngine();
  if (engine === "gas") return await worker({ type: "pdf", model });
  if (engine !== "native") throw new auth.AppError("PDFの作り方の設定が正しくありません（SEISAN_PDF_ENGINE）");
  try {
    const pdfLib = await import("npm:pdf-lib@1.17.1");
    const fontkit = (await import("npm:@pdf-lib/fontkit@1.1.1")).default;
    const out = await renderStatementPdf(model, { pdfLib, fontkit, fonts: await loadFonts() });
    return { b64: out.b64 };
  } catch (e) {
    console.error("statement-pdf failed", (e as Error).message.replace(/「[^」]*」/g, "")); // 金額・取引先名・文字そのものはログに出さない（欠けた文字は U+ の番号だけ）
    throw new auth.AppError("PDFの作成に失敗しました：" + (e as Error).message);
  }
}
