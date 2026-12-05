# markdawn2

mowa-net.jp の `/restricted/` 以下で動かす、自分用の文書置き場(Notion の代わり)。
WYSIWYG で Markdown を書き、PHP と SQLite で保存する。

- 要件: [docs/requirements.md](docs/requirements.md)
- 設計: [docs/design.md](docs/design.md)

## 開発

```sh
nvm use                 # Node 24(.nvmrc)
npm install && (cd web && npm install)
npm run test:api        # API のテスト
npm run test:web        # 画面側の単体テスト
npm run test:e2e        # ブラウザでの通し確認(Playwright は ~/work-misc/browser-check のものを使う)

# API を手元で動かす
MARKDAWN2_DATA_DIR=/tmp/md2 MARKDAWN2_DEV_USER=me@example.com \
  php -d upload_max_filesize=21M -d post_max_size=22M -S 127.0.0.1:8080 -t api scripts/dev-router.php
# 別の端末で画面を開発サーバで動かす(api.php は 8080 に転送される)
cd web && npm run dev
```
