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
- 32 x 32 の共同ピクセルキャンバス
- ペン、バケツ、直線、四角、円ツール
- 色の追加と、削除モードで安全に削除できるパレット
- Ctrl+Z / Undo ボタンによる直前操作の取り消し
- Ctrl+Y / Ctrl+Shift+Z / Redo ボタンによるやり直し
- キャンバスホバー時の塗り位置プレビュー
- PNG保存
- Supabase Realtime 設定時のピクセル、パレット、カーソル、参加者同期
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

環境変数が空のときはローカル保存だけで動きます。環境変数を入れると、同じ部屋キーに入ったブラウザ同士でピクセル、パレット、カーソル、参加者が同期されます。

## DB永続化を足す場合

`supabase/schema.sql` を Supabase SQL Editor に貼り付けます。この雛形の現在の画面は Broadcast 中心なので、DBの rooms / room_members / pixel_ops は次の段階で API Route や Server Actions から使います。

## 次に作るもの

最終MVPの実装手順は [`docs/mvp-implementation-plan.md`](docs/mvp-implementation-plan.md) に整理しています。

優先順は、透明セル・サイズ選択・ズーム・スポイトなどのローカル描画仕様を先に合わせ、その後にログイン不要の部屋API、最大10人制限、1時間無人削除、作品ファイル保存/読込を追加します。
