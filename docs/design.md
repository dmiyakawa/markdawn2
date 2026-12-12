# markdawn2 設計

要件は [requirements.md](./requirements.md) を参照。項目番号(F1 など)はそちらと対応する。

## 全体構成

```
ブラウザ
  └─ https://<ホスト>/<置き場所>/                (mod_auth_openidc で保護)
       ├─ index.html, assets/*     … Vite でビルドした静的ファイル
       ├─ api.php/...              … PHP の API(PATH_INFO で振り分け)
       └─ files/<sha256>.<ext>     … 画像(Alias で /var/lib/markdawn2/files を公開)

/var/lib/markdawn2/          (www-data 所有、Web からは files/ だけが見える)
  ├─ markdawn2.sqlite
  └─ files/
```

- 常駐プロセスは持たない。Node はビルドと開発にだけ使う(N1)
- ログインしている人は `$_SERVER['REMOTE_USER']`(メールアドレス)でわかる。利用者は1人なので権限の判定はしない。作成者と更新者の記録にだけ使う

## フロントエンド

- Vue 3 + TypeScript + Vite
- エディタは **Milkdown Crepe**(`@milkdown/crepe`)。ProseMirror をもとにしたもので、Markdown を内部形式として読み書きする(F3)
  - 表、チェックボックス、コードブロック(内部で CodeMirror を使う)、画像ブロック、スラッシュメニューが最初から入っている
  - 画像を挿入したときは、ImageBlock 機能の `onUpload` で API に送り、返ってきた URL を本文に入れる(F4)
  - Mermaid は、コードブロックのプレビュー機能から呼ぶ。`mermaid` はそのときに初めて読み込み、`securityLevel: 'strict'` で使う(F11)
- 画面の切り替えは、ハッシュを使ったルーティング(`#/p/<id>`)で行う。アプリは常に1つの URL で開くので、Apache 側に書き換えの設定は要らない
- トップページ(`#/`)では、最後に開いていたページを開く。最後に開いたページは、ブラウザの localStorage(`markdawn2.lastPage`)に覚える。そのため端末ごとに別々になる。覚えたページがない(初めて、または削除済み)ときは、一番上の階層の先頭のページを開く。ページを削除した後も同じ決め方で移る。URL は `history.replaceState` で `#/p/<id>` に置き換え、「戻る」で `#/` に戻って再び飛ばされないようにする。ページが1つもないときだけ、案内を出す
- 画面の構成
  - 左上:アプリ名の左に `《` を置き、`../`(一つ上の階層)へ上がるリンクにする
  - 左:検索窓、ページの木(検索語があるときは検索結果に替わる)、ゴミ箱へのリンク
  - 右:タイトル欄、エディタ、保存状態の表示、メニュー(ソース表示・履歴・書き出し・削除)
- ソース表示(F10)は `<textarea>` を使う。WYSIWYG に戻すとき、エディタの中身をまるごと置き換える
- 履歴(F9)はダイアログで出す。版を選ぶと読み取り専用のエディタで表示し、「この版に戻す」で保存を済ませてから API で戻し、編集画面を作り直す
- ドラッグ中(段落の並べ替え、サイドバーの木)は、スクロールできる領域の上端・下端から 90px 以内にカーソルがあると、その向きにスクロールする(`web/src/dragAutoScroll.ts`)。どちらもブラウザ標準のドラッグを使っている。標準のドラッグでは、ブラウザ自身のスクロールは端から 10px ほどでしか効かない。また Chrome ではドラッグ中にホイールが効かない。そのため、画面の外の位置へ運べなかった。端に近いほど速く動かす。`dragover` が来なくなったら(ウィンドウの外へ出たなど)止める
- 配色は OS(ブラウザ)のライト・ダークの設定に従う(`prefers-color-scheme`)。アプリの中に切り替えのボタンは置かない。色は `web/src/style.css` の CSS 変数にまとめ、ダークのときに差し替える。Crepe は `frame.css` を読み込み、ダークのときだけ `frame-dark.css` と同じ色の変数を `.crepe-root .milkdown` に上書きする(読み込むファイルを切り替えると、設定を変えたときにその場で追従できないため)。コードブロック(CodeMirror)は Crepe の既定の oneDark のままで、ライトでも暗い。Mermaid の図は、描いた時点の設定に合わせて `dark` / `default` のテーマで描く。描いた後に設定を変えても、その図は描き直すまで元の色のまま
- アイコンは `web/public/favicon.svg`(海から昇る朝日)。SVG のアイコンを使えないブラウザ向けの `favicon-32.png` と、iOS のホーム画面向けの `apple-touch-icon.png` は、`node scripts/make-icons.mjs` で SVG から作り、コミットしておく。同じホストの他のページと見分けられるようにするため
- 表示の幅(F13)は、ページのメニューの左にある「標準・広め・いっぱい」の切り替えで選ぶ。最大幅はそれぞれ 900px・1280px・制限なし(サイドバーを除いた領域いっぱい)。`<html data-page-width>` に値を付け、`style.css` の CSS 変数 `--page-width` を差し替える。編集画面とゴミ箱に効く。選んだ値は localStorage(`markdawn2.pageWidth`)に覚え、別のタブで変えたら `storage` イベントで追従する(`web/src/pageWidth.ts`)。狭い画面(720px 以下)ではどれも同じ幅になるので、切り替えは出さない
- リンク(F15, `web/src/linkEdit.ts`, `web/src/components/LinkEditPopup.vue`)
  - リンクの mark を `inclusive: false` にする(`linkSchema.key` の設定を上書き)。ProseMirror の mark は既定では末尾で打った文字を取り込むため、URL を貼った直後に「 テスト」と打つと `[URL テスト](URL)` になっていた
  - ただし、表示文字列が URL と同じリンクの末尾で URL に使える ASCII 文字(RFC 3986 の文字と `%`)を打ったときは、`handleTextInput` で表示文字列と URL を一緒に伸ばす。空白や日本語(IME の入力を含む)はリンクの外に入る。文末の `.` や `)` も URL の文字なので伸びる(後でポップアップで直す)
  - Crepe のリンクのツールチップ(ホバーで出て、URL だけを書き換える)は無効にし、自前のポップアップを出す。リンクの文字をクリックすると開き、「テキスト」「URL」の2つの欄と、反映・リンクを外す・開く・閉じるのボタンを置く。テキストを空にすると URL を表示し、URL を空にするとリンクを外す。URL は `sanitizeLinkHref` を通し、`javascript:` などは反映しない。カーソルがリンクの外に出る、Esc、エディタの外を押す、のどれかで閉じる。同じリンクが太字などで複数のテキストに分かれていても、1つのリンクとして扱う
  - ツールバーのリンクのボタン(`toggleLinkCommand`)は `linkTooltipAPI` を呼ぶので、その中身を差し替えて同じポップアップを出す(選んだ文字列がテキスト欄に入る)
- 書き出し(F12)は、タイトルがあれば先頭に `# タイトル` を付けた `.md` をダウンロードさせる
- ゴミ箱(F8)は `#/trash` の画面。削除は編集画面のボタンから行い、保存を済ませてからゴミ箱へ移す
- 本文の HTML はエディタ(ProseMirror のスキーマ)を通して作られる。生の HTML はそのまま描かない(N3)。履歴の閲覧など読むだけの画面でも、同じエディタを読み取り専用にして使う

### 保存の流れ(F5, F6)

1. 入力が 2 秒止まったら、`PUT api.php/pages/{id}` に `{title, body, base_version}` を送る
2. サーバは `base_version` が今の版と同じなら保存して `version + 1` を返す。違えば `409` と今の内容を返す
3. `409` が返ったら自動保存を止め、「サーバ側の版を読み込む/こちらの内容で上書きする」を選ばせる
4. 送信は同時に1つまでにする。送信中に入力があれば、終わった後にもう一度送る
5. 保存されていない変更がある間は `beforeunload` で警告する
6. 別のページへ移る前に保存を済ませる。保存できなかったときは、移動するか確かめる
7. ログインの期限が切れたら(401)、画面の上に知らせを出し、保存は間隔を空けて再試行し続ける。「ログインし直す」で `relogin.html` を別のタブに開く。このタブは読み直さないので、保存していない変更は残る。`relogin.html` は認証を通った後に表示され、`BroadcastChannel` で元のタブに知らせて閉じる。元のタブは、その知らせを受けたとき、またはタブに戻ったときに、一覧の読み直しと保存をすぐやり直す

実装は `web/src/autosave.ts`(Vue に依存しない)と `web/src/components/PageEditor.vue`。気をつける点が2つある。

- Milkdown の変更通知(`markdownUpdated`)は 200ms まとめてから届き、エディタを閉じると保留分は捨てられる。そのため、保存の前やページを離れる前には、通知を待たずにエディタから直接本文を読む。通知だけに頼っていたときは、入力の直後にページを切り替えると、その入力が失われた(E2E で検出)
- Crepe は読み込んだ Markdown の表記を揃えるので、エディタから読んだ本文は、編集していなくても保存済みの本文と一致しない。読み込み直後にエディタが返す本文を基準として覚え、それと同じなら「変更なし」と扱う。開いて閉じるだけで保存が走らないようにするため

## API

API の入口は `api/api.php`。レスポンスはすべて JSON で、エラーは `{error: {code, message}}` の形で返す。ログインしていなければ 401 を返す。状態を変えるリクエストは、`Content-Type: application/json` と `X-Requested-With: markdawn2` の両方が付いているときだけ受け付ける(N3 の CSRF 対策。他のサイトのフォームからは、これらのヘッダーを付けて送れない)。

| メソッドとパス | 内容 |
|---|---|
| `GET pages` | 木を作るための一覧(id, parent_id, position, title, updated_at)。本文は含めない |
| `POST pages` | 作成 `{parent_id, title}` |
| `GET pages/{id}` | 1件(本文と version を含む) |
| `PUT pages/{id}` | 保存 `{title, body, base_version, force?}`。版が合わなければ 409 と今の内容(`error.current`)を返す。`force: true` なら照合せずに上書きする。内容が変わらなければ版を上げない |
| `POST pages/{id}/move` | 移動 `{parent_id, index}`。`index` は移動先の兄弟(自分を除く)の中での位置で、0 始まり。自分や子孫の下へは移動できない。本文の版は変えない(サイドバーで動かしても、編集中の画面と衝突しないようにするため) |
| `DELETE pages/{id}` | ゴミ箱へ移す(子孫も一緒に) |
| `POST pages/{id}/restore` | ゴミ箱から戻す |
| `GET trash` | ゴミ箱の一覧 |
| `DELETE trash/{id}` | 子孫と履歴ごと完全に削除 |
| `GET pages/{id}/revisions` | 履歴の一覧 |
| `GET revisions/{rid}` | 履歴の1件 |
| `POST revisions/{rid}/restore` | その版に戻す `{base_version}`。今の内容を履歴に積んでから置き換える。版が合わなければ 409 |
| `GET search?q=` | 全文検索。空白で区切った語をすべて含むページを、最大 50 件返す。各件に本文の該当箇所の前後(`snippet`)を付ける |
| `POST images` | 画像のアップロード(multipart)。`{url}` を返す |

## データベース(SQLite)

```sql
CREATE TABLE pages (
  id          INTEGER PRIMARY KEY,
  parent_id   INTEGER REFERENCES pages(id),
  position    REAL    NOT NULL,          -- 兄弟の中での並び順。間に挿入するときは前後の中間値を使う
  title       TEXT    NOT NULL DEFAULT '',
  body        TEXT    NOT NULL DEFAULT '',  -- Markdown
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL,
  created_by  TEXT    NOT NULL,
  updated_by  TEXT    NOT NULL,
  deleted_at  TEXT                      -- NULL でなければゴミ箱の中
);

CREATE TABLE revisions (
  id          INTEGER PRIMARY KEY,
  page_id     INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  title       TEXT    NOT NULL,
  body        TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  created_by  TEXT    NOT NULL
);

CREATE TABLE images (
  sha256      TEXT PRIMARY KEY,
  ext         TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  created_at  TEXT    NOT NULL,
  created_by  TEXT    NOT NULL
);

-- 日本語を検索するため trigram で分割する(SQLite 3.46 で動作を確認済み)
CREATE VIRTUAL TABLE pages_fts USING fts5(
  title, body, content='pages', content_rowid='id', tokenize='trigram'
);
-- pages の INSERT/UPDATE/DELETE に合わせて pages_fts を更新するトリガーを置く
```

- 接続するたびに `PRAGMA journal_mode=WAL; foreign_keys=ON; busy_timeout=5000` を設定する
- スキーマの版は `PRAGMA user_version` で管理し、起動時に足りない移行を順に実行する
- **履歴(F9)**:保存のたびに版を積むと多すぎる。そのため、保存する直前の内容を、最後の履歴から 10 分以上たっている場合にだけ `revisions` に積む。ほかに、衝突時に上書きする直前と、履歴の版に戻す直前にも積む
- **並び順**:`position` は兄弟の中での順番を表す実数。間に入れるときは前後の中間値を使い、精度が尽きたら兄弟を 1, 2, 3... に振り直す
- **ゴミ箱(F8)**:削除するとき、そのページとまだ削除されていない子孫に同じ `deleted_at` を付ける。戻すときは同じ `deleted_at` を持つ子孫だけを戻すので、先に個別に削除した子ページは戻らない。親がゴミ箱の中にあるときは、一番上の階層の末尾に戻す
- **検索(F7)**:trigram は 3 文字以上でないと検索できない。3 文字以上の語は FTS5 で、2 文字以下の語は `LIKE` で探し、すべてを満たすものを返す。語は `"..."` で囲んで FTS の演算子として解釈させず、`LIKE` の `%` と `_` はエスケープする。並び順は FTS を使ったときは関連度(タイトルの一致を本文の5倍に重み付け)、使わなかったときは更新日時の新しい順
- **画像(F4)**:`POST images` に multipart の `file` 欄で送る。貼り付けとドロップは `@milkdown/kit/plugin/upload` の uploader で、ファイル選択は Crepe の画像ブロックの `onUpload` で受け、どちらも同じ API を呼ぶ
  - 貼り付けとドロップでは、upload プラグインは画像をその位置にそのまま差し込む。そのため空の段落で貼ると、空の段落が残ってその後ろに画像が入る。空の段落で貼ったときは、その段落を画像と入れ替える(`web/src/imagePaste.ts`)。アップロード中も編集できるので、貼った時点の段落(ノードそのもの)を覚えておき、終わったときに空のまま1か所だけ見つかれば入れ替える。見つからなければプラグインに任せる。カーソルは画像の次の段落の先頭に置く。画像が文書の末尾になるときは、続けて書けるよう空の段落を1つ残す
  - 中身の SHA-256 をファイル名にする。同じ画像は1つにまとまる
  - 種類は拡張子を信じず、`getimagesize()` で判定する
  - 本文には `files/<sha256>.<ext>` という相対 URL で書く。ハッシュを使ったルーティングなので、相対 URL がずれない
  - どのページからも参照されなくなった画像の掃除は、後で手作業か cron で行う(初期は作らない)

## 一括取り込み(F14)

`tools/import-bundle.php` をサーバ上で www-data として実行する。API とは別の入口で、Web には置かない。
本番では Web に置いた `lib/` を `--lib` で指定して読み込む。そうすれば、スキーマと画像の扱いは API と同じになる。

```
sudo -u www-data php import-bundle.php --lib /var/www/html/restricted/markdawn2/lib [--dry-run] <束のディレクトリ>
```

入力は、変換元のツールに依存しない「束」とする。各ツールの書き出しを束に変える変換は、このリポジトリの外で行う。

```
<束>/pages.json   {"title": "最上位ページの題", "user": "作成者として記録する名前",
                   "pages": [{"key": "...", "parent": "親の key か null", "title": "...", "body": "..."}]}
<束>/files/       本文から参照する画像。ファイル名は英数字と . _ - だけ
```

- `pages` は親が子より前に並ぶ。並び順は兄弟の中での順番になる。`parent` が null のページは最上位ページの直下に入る
- 本文には、次の 2 種類の仮のリンク先を書ける。取り込み時に本物に置き換える
  - `markdawn2-import:page/<key>`: 取り込んだページの `#/p/<id>` に置き換える
  - `markdawn2-import:file/<名前>`: `files/` の画像を保存し、その URL(`files/<sha256>.<ext>`)に置き換える
- 画像の保存は API のアップロードと同じ関数を通す。種類の判定と大きさの上限も同じ
- 1 つのトランザクションで入れる。途中で失敗したら DB には何も残らない。それまでに保存した画像のファイルは残るが、どこからも参照されないだけなので害はない
- 同じ題の最上位ページが既にあれば、二重の取り込みとみなして止める
- 取り込んだページの版は 1 で、履歴は作らない
- `--dry-run` は、すべて検証したうえで最後にロールバックする

## Apache の設定

設定例は `deploy/apache-markdawn2.conf`。要点は次のとおり。

- `files/` は Alias で `/var/lib/markdawn2/files/` を指す。そのディレクトリでは PHP を実行させず、`nosniff` と `default-src 'none'` の CSP を付ける
- PHP の `upload_max_filesize` は既定で 2MB と小さいので、アプリのディレクトリだけ 21MB に上げる(画像の上限は 20MB)
- `lib/` は Web から読めないようにする。`<Directory>` の `Require all denied` では効かない。後から適用される、認証のための `<Location>` の `Require` に上書きされるためで、手元で動かした Apache で、ログインすれば見えてしまうことを確かめた。そこで、認可より前に効く `RedirectMatch 404` を使う
- `files/` にも、その `<Location>` の認証がかかる(同じく手元の Apache で確認)
- mod_auth_openidc のセッションは、何も指定しないと 5 分間リクエストがないだけで切れる(`OIDCSessionInactivityTimeout` の既定値)。アプリは入力したときしか通信しないので、読んでいるだけで期限が切れる。本番で実際に起きた。そこで期限を延ばす。また、セッションを Cookie に持たせる(`OIDCSessionType client-cookie`)。既定ではサーバの共有メモリに置かれ、logrotate が毎晩行う reload で消えるおそれがあるため。ブラウザから API への通信(fetch)では、期限が切れていると mod_auth_openidc はログイン画面へ転送せずに 401 を返す

開発とテストでは、Apache の Alias の代わりに `scripts/dev-router.php` を PHP の組み込みサーバのルーターとして使う。このルーターは `files/<sha256>.<ext>` をデータディレクトリから返す。

アプリ本体(`index.html`, `assets/`, `api.php`, `lib/`)は Apache の公開ディレクトリの下に置く。手順は `deploy/README.md`。

## ディレクトリ構成

```
markdawn2/
  docs/           要件と設計
  web/            フロントエンド(Vite)
  api/            PHP(api.php, lib/*.php, migrations)
  tests/api/      API のテスト(php -S で起動し、Vitest から叩く)
  deploy/         Apache の設定例、デプロイスクリプト
  tools/          サーバ上で実行するコマンド(一括取り込み)
```

## テスト(N5)

- API:一時ディレクトリに作った DB を使って `php -S` を起動し、Vitest から HTTP で叩く。ページの CRUD、版の衝突、木の移動(循環の禁止)、ゴミ箱、検索、画像の種類判定を確かめる
- Markdown の往復:確認用の Markdown を用意し、Crepe に読み込ませて書き出すと同じになるかを確かめる(F3。表、入れ子リスト、チェックボックス、`&` や `<` を含む文、コードブロック、画像)
- ユニットテストの件数は目標にしない

## 開発環境の前提

- テストはリポジトリの直下で実行する。`npm run test:api` は API、`npm run test:web` は画面側の単体テスト(自動保存と木の処理)、`npm run test:e2e` はビルドした画面をヘッドレス Chromium で操作する通し確認
- `npm run test:api` はPHP の組み込みサーバを4ワーカーで起動するので、同時保存の扱いも確かめられる
- 組み込みサーバで動かすときは、`MARKDAWN2_DATA_DIR`(データの置き場所)と `MARKDAWN2_DEV_USER`(REMOTE_USER の代わり)を環境変数で渡す。`MARKDAWN2_DEV_USER` が効くのは組み込みサーバのときだけ

- Vitest 5 は Node 22.12 以上が必要。ここにある Node は 20.19.4 なので、nvm で Node 24 を入れる
- composer は入っていないので、PHP 側は外部のライブラリを使わずに書く

## Crepe の検証結果(2026-12-05)

`web/spike/` で、Crepe 7.23.1 をヘッドレス Chromium で動かして確かめた。再現するには、`web/` で `npx vite build --config spike/vite.config.ts` を実行し、`dist-spike/` を HTTP で配信してから `node spike/run.mjs <URL> spike/fixture.md <png>` を実行する。

- **書式の往復(F3)**:問題なし。`spike/fixture.md`(表、入れ子リスト、チェックボックス、引用、水平線、コードブロック、Mermaid、画像、`&` や `<` を含む文、行の途中の改行)を読み込んで書き出しても、内容は失われなかった
  - 1回目の書き出しでだけ、表記が揃えられる(`AT&T` が `AT\&T` に、`5 * 3` が `5 \* 3` になる、表の空白の詰め方が変わる)。2回目以降は1回目とまったく同じになる。表示される内容は変わらないので、問題にしない
- **画像の貼り付け(F4)**:`@milkdown/kit/plugin/upload` の `uploader` を差し替えれば、貼り付けたファイルを受け取れる。カーソルのある段落の直後に、画像ブロックとして入る。ドロップも同じ仕組みを通る
  - Crepe の画像ブロックは、Markdown の alt に表示倍率(`1.00` など)を、title にキャプションを入れる。alt が説明文にならない点は受け入れる
- **Mermaid(F11)**:コードブロックの `renderPreview` から `mermaid` を後から読み込んで描ける。ソースの下にプレビューが出る
- **ビルドの大きさ**:最初に読み込む JS は 1.1MB(gzip 後 341KB)。画面を作った後は 1.5MB(gzip 後 475KB)になった。増えた理由はまだ調べていない。Mermaid は別のファイルに分かれ、使うときにだけ読み込まれる。LaTeX 機能を無効にしても大きさは変わらなかった。自分用なのでこのまま進める

この結果から、エディタは Crepe に決める。

## 着手順

1. **検証**:Crepe について、画像の貼り付けとドロップが `onUpload` を通るか、コードブロックのプレビューで Mermaid を描けるか、F3 の書式を往復させても崩れないか、ビルドの大きさはどの程度かを確かめる。だめなら Tiptap も比べる
2. **API**:DB の移行処理とページの CRUD、版の衝突、木の移動を、テスト付きで作る
3. **画面**:サイドバーの木、エディタ、自動保存、衝突時の選択
4. **画像のアップロード**
5. **検索、ゴミ箱、履歴、ソース表示、書き出し**
6. **デプロイ**:Apache の設定と `/var/lib/markdawn2` の準備
