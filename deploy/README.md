# デプロイ手順

置き場所:

| 用途 | パス | 所有者 |
|---|---|---|
| アプリ(index.html, assets/, api.php, lib/) | `/var/www/html/restricted/markdawn2/` | 利用者(dmiyakawa) |
| データ(SQLite と画像) | `/var/lib/markdawn2/` | www-data |

URL は `https://mowa-net.jp/restricted/markdawn2/`。認証は既存の `<Location /restricted/>` がかかる。

## 初回

```sh
# 1. データディレクトリ(root が必要)。DB と画像は初回のアクセスで作られる
sudo install -d -o www-data -g www-data -m 0750 /var/lib/markdawn2

# 2. アプリを置く(sudo 不要)
cd ~/src/markdawn2 && nvm use && deploy/deploy-app.sh

# 3. Apache の設定(root が必要)
#    deploy/apache-markdawn2.conf の中身を、/etc/apache2/sites-available/001-default-ssl.conf の
#    <VirtualHost _default_:443> の中(</VirtualHost> の直前など)に貼る。
#    書き換える前に控えを取っておく。
sudo cp -p /etc/apache2/sites-available/001-default-ssl.conf ~/001-default-ssl.conf.bak-$(date +%Y%m%d)
sudoedit /etc/apache2/sites-available/001-default-ssl.conf

# 4. 設定を検査してから再読み込み
sudo apachectl configtest && sudo systemctl reload apache2
```

## 確認

ブラウザで `https://mowa-net.jp/restricted/markdawn2/` を開き、ログインしてから次を確かめる。

- ページを作って本文を入れ、右上が「保存済み」になる。再読み込みしても残っている
- 画像を貼り付けると表示される(`files/` の Alias と、アップロード上限の設定が効いている)
- 次の URL がどれも 404 か 403 になる
  - `https://mowa-net.jp/restricted/markdawn2/lib/db.php`(`lib/` を隠す設定)
  - `https://mowa-net.jp/restricted/markdawn2/files/`(一覧を出さない設定)
- ログインしていないブラウザ(シークレットウィンドウなど)で `.../markdawn2/api.php/pages` を開くと、ログイン画面に飛ぶ

うまくいかないときは `sudo tail /var/log/apache2/error.log` を見る。PHP のエラーも `markdawn2:` を頭に付けてここに出る。

## 更新

```sh
cd ~/src/markdawn2 && nvm use && deploy/deploy-app.sh
```

DB のスキーマは、新しい版の最初のアクセスで自動的に移行される(`api/lib/db.php` の `migrations()`)。

## バックアップ

`/var/lib/markdawn2/` をまるごと控えればよい。DB は使用中でも壊さずに複製できるよう、SQLite の `VACUUM INTO` を使う。

```sh
sudo -u www-data php -r '(new PDO("sqlite:/var/lib/markdawn2/markdawn2.sqlite"))->exec("VACUUM INTO \"/var/lib/markdawn2/backup.sqlite\"");'
sudo tar czf ~/markdawn2-$(date +%Y%m%d).tar.gz -C /var/lib markdawn2/backup.sqlite markdawn2/files
sudo rm /var/lib/markdawn2/backup.sqlite
```
