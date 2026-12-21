# 精算書PDFで使うフォント

| ファイル | 書体 | 許諾 | 入手元 | 大きさ | sha256 |
|---|---|---|---|---|---|
| BIZUDPGothic-Regular.ttf | BIZ UDPゴシック Regular | SIL Open Font License 1.1（再配布・埋め込み可。単体販売は不可） | https://github.com/googlefonts/morisawa-biz-ud-gothic （fonts/ttf/） | 4,669,688 B | 258d7156c165f2ff… |
| BIZUDPGothic-Bold.ttf | BIZ UDPゴシック Bold | 同上 | 同上 | 4,640,596 B | 30eba52fc837e8b6… |
| OFL.txt | 許諾の全文 | — | 同上 | 4,408 B | e753d7155d53c747… |

（sha256 は先頭16桁。全桁は `pdf.ts` の FONTS にある。読み込むときに全桁を照らし、違えばエラー）

- 制作: 株式会社モリサワ。「BIZ UDPGothic」は予約フォント名のため、改変して配るときは名前を変えること（フォント本体は無改変）。
- **このフォルダにはフォント本体を置かない**。Supabase の公式の説明では、静的ファイルは `--use-api` の配置に入らず、サーバー側の取りまとめは5MBまで（フォント2つで約9.3MB）。そのため、非公開の Storage（`settle-files` の `fonts/`）に置き、関数が最初の1回だけ読んで覚える。置く作業は本番への書き込みなので、社長のOKのあとに行う。
- PDFには、使った文字の字形だけが入る。pdf-lib 標準の subset は BIZ UDPゴシックで多くの字形が欠けるため、`font-subset.ts`（字形の番号を変えずに、使わない字形を空にする）で作る。
- 全文字の収録確認: 精算書に出る文字がフォントに無いときは、黙って欠けさせずエラーにする。試験の結果（㈱㈲㈳・晃・髙・﨑は収録。「𠮷」（つちよし）は未収録）は、設計役への報告にある。
