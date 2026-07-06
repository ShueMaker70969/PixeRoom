# Pixel Room

Next.js + Supabase Realtime Broadcast の共同ピクセルアート雛形です。最大10人程度の小さな部屋を想定しています。

## 起動

```bash
npm install
npm run dev
```

ブラウザで `http://localhost:3000` を開きます。

## 現在の機能

- 部屋キーで入室、招待リンクをコピー
- 16 / 32 / 64 / 128 / 256 のキャンバス作成
- 参加者ごとのズーム表示（プリセット選択とマウスホイール微調整）
- ペン、影/光ブラシ、透明消しゴム、バケツ、直線、四角、円、スポイト（B/S/E/G/I/L/U/Shift+U のショートカット、描画ツールは1-32pxの丸ブラシ太さ変更、四角/円は枠/塗り切替）
- ローカル選択範囲、四角/円/ラッソ/ポリゴンラッソ/マジックウォンド、マスク描画、切り取り選択移動（M/Shift+M/Q/Shift+Q/W）
- 透明度付き色の追加、通常合成での半透明描画、削除モードで安全に削除できる個人パレット
- Ctrl+Z / Undo ボタンによる直前操作の取り消し
- Ctrl+Y / Ctrl+Shift+Z / Redo ボタンによるやり直し
- キャンバスホバー時の塗り位置プレビュー
- 影/光ブラシの強さと色味パラメータ
- 倍率を選べるPNG保存
- `.pixelroom` 作品ファイルの保存と、新しい部屋としての読込
- Supabase Realtime 設定時のピクセル、カーソル、参加者同期
- Supabase未設定時のローカル保存モード

## Supabase を使う場合

1. Supabaseで新しいプロジェクトを作成します。
2. Project Settings > API から URL と anon public key を確認します。
3. `.env.local.example` を `.env.local` にコピーして値を入れます。

```bash
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
```

4. `npm run dev` を再起動します。

環境変数が空のときはローカル保存だけで動きます。環境変数を入れると、同じ部屋キーに入ったブラウザ同士でピクセル、カーソル、参加者が同期されます。パレット、選択ツール、ズーム、Undo/Redo履歴は各参加者ごとの状態です。

## DB永続化を足す場合

`supabase/schema.sql` を Supabase SQL Editor に貼り付けます。この雛形の現在の画面は Broadcast 中心なので、DBの rooms / room_members / pixel_ops は次の段階で API Route や Server Actions から使います。

## 次に作るもの

最終MVPの実装手順は [`docs/mvp-implementation-plan.md`](docs/mvp-implementation-plan.md) に整理しています。

透明セル・サイズ選択・ズーム・スポイト・個人パレット・作品ファイル保存/読込までは実装済みです。次はログイン不要の部屋API、鍵付き部屋、最大10人制限、1時間無人削除を追加します。
