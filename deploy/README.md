# デプロイ手順

置き場所(アプリのパスは例。実際の置き場所に読み替える):

| 用途 | パス | 所有者 |
|---|---|---|
| アプリ(index.html, assets/, api.php, lib/) | `/var/www/html/markdawn2/` | デプロイする利用者 |
| データ(SQLite と画像) | `/var/lib/markdawn2/` | www-data |

認証は、置き場所を含む範囲にかけてある既存の `<Location>`(mod_auth_openidc)に任せる。

## 初回

```sh
# 1. データディレクトリ(root が必要)。DB と画像は初回のアクセスで作られる
sudo install -d -o www-data -g www-data -m 0750 /var/lib/markdawn2

# 2. アプリを置く(sudo 不要)。手元(開発マシン)でビルドし、ssh 越しに置く
cd ~/src/markdawn2 && nvm use && deploy/deploy-app.sh <ホスト>:/var/www/html/markdawn2

# 3. Apache の設定(root が必要)
#    deploy/apache-markdawn2.conf のパスを置き場所に合わせて書き換え、HTTPS のサイト設定の
#    <VirtualHost *:443> の中(</VirtualHost> の直前など)に貼る。
#    書き換える前に控えを取っておく。
sudo cp -p /etc/apache2/sites-available/<サイト設定>.conf ~/<サイト設定>.conf.bak-$(date +%Y%m%d)
sudoedit /etc/apache2/sites-available/<サイト設定>.conf

# 4. 設定を検査してから再読み込み
sudo apachectl configtest && sudo systemctl reload apache2
```

## 確認

ブラウザでアプリの URL を開き、ログインしてから次を確かめる。

- ページを作って本文を入れ、右上が「保存済み」になる。再読み込みしても残っている
- 画像を貼り付けると表示される(`files/` の Alias と、アップロード上限の設定が効いている)
- 次の URL がどれも 404 か 403 になる
  - `.../markdawn2/lib/db.php`(`lib/` を隠す設定)
  - `.../markdawn2/files/`(一覧を出さない設定)
- ログインしていないブラウザ(シークレットウィンドウなど)で `.../markdawn2/api.php/pages` を開くと、ログイン画面に飛ぶ

うまくいかないときは `sudo tail /var/log/apache2/error.log` を見る。PHP のエラーも `markdawn2:` を頭に付けてここに出る。

## 更新

手元(開発マシン)で実行する。ビルドは手元で行い、rsync で ssh 越しに置くので、サーバ側に Node やソースは要らない。

```sh
cd ~/src/markdawn2 && nvm use
deploy/deploy-app.sh -n <ホスト>:/var/www/html/markdawn2   # 中身が変わるファイルを見るだけ
deploy/deploy-app.sh    <ホスト>:/var/www/html/markdawn2
```

サーバの上で直接置くときは、置き場所をパスだけにする(例: `/var/www/html/markdawn2`)。

DB のスキーマは、新しい版の最初のアクセスで自動的に移行される(`api/lib/db.php` の `migrations()`)。

## バックアップ

`/var/lib/markdawn2/` をまるごと控えればよい。DB は使用中でも壊さずに複製できるよう、SQLite の `VACUUM INTO` を使う。

```sh
sudo -u www-data php -r '(new PDO("sqlite:/var/lib/markdawn2/markdawn2.sqlite"))->exec("VACUUM INTO \"/var/lib/markdawn2/backup.sqlite\"");'
sudo tar czf ~/markdawn2-$(date +%Y%m%d).tar.gz -C /var/lib markdawn2/backup.sqlite markdawn2/files
sudo rm /var/lib/markdawn2/backup.sqlite
```
