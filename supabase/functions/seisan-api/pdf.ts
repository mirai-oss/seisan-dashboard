// 精算書PDFの作り方を切り替える入口【下書き・未配置】。index.ts の worker({type:"pdf"}) の呼び出し3か所は、ここ（makePdf）を呼ぶだけにする。
// 設定は1つ: 環境変数 SEISAN_PDF_ENGINE = "gas"（今のGAS・初期値）／"native"（この関数の中で作る）。
// "native" で失敗したときは、黙ってGASに戻さずエラーにする（GASの古い表記のPDFが混ざるのを防ぐため）。
import * as auth from "./auth.ts";
import { renderStatementPdf, type Fonts } from "./statement-pdf.ts";

export type PdfModel = Record<string, unknown>;
type Worker = (job: Record<string, unknown>) => Promise<{ b64: string }>;

export const pdfEngine = () => (Deno.env.get("SEISAN_PDF_ENGINE") ?? "gas").trim().toLowerCase();

let fontsPromise: Promise<Fonts> | null = null;
const loadFonts = () => (fontsPromise ??= (async () => {
  const rd = (n: string) => Deno.readFile(new URL(`./fonts/${n}`, import.meta.url));
  return { regular: await rd("BIZUDPGothic-Regular.ttf"), bold: await rd("BIZUDPGothic-Bold.ttf") };
})().catch((e) => { fontsPromise = null; throw e; }));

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
