# CLAUDE.md

- 要件は `docs/requirements.md`、設計は `docs/design.md` にある。作業の前に読み、決めたことや変わったことはそこに書き戻す
- 要件にない機能は足さない。足すときは先に `docs/requirements.md` に書いてから作る
- 前身の `~/src/markdawn` とはコードを共有しない。参考にするのはよいが、コピーはしない
- 実行環境は Apache + mod_php + SQLite。常駐プロセスや DB サーバを増やす設計にしない(メモリ 1GB のホスト)
- PHP は外部ライブラリなし(composer なし)で書く
- テストは件数やカバレッジを目標にしない。データが壊れないこと、Markdown が往復で崩れないことを確かめる
