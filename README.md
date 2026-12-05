# markdawn2

mowa-net.jp の `/restricted/` 以下で動かす、自分用の文書置き場(Notion の代わり)。
WYSIWYG で Markdown を書き、PHP と SQLite で保存する。

- 要件: [docs/requirements.md](docs/requirements.md)
- 設計: [docs/design.md](docs/design.md)

## 開発

```sh
nvm use                 # Node 24(.nvmrc)
npm install && npm run test:api

# API を手元で動かす
MARKDAWN2_DATA_DIR=/tmp/md2 MARKDAWN2_DEV_USER=me@example.com php -S 127.0.0.1:8080 -t api
```
