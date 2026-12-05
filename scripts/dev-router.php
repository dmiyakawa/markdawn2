<?php
declare(strict_types=1);

// PHP の組み込みサーバ(php -S)用のルーター。開発とテストでだけ使い、本番には置かない。
// 本番では Apache の Alias が files/ をデータディレクトリに向けるので、ここではその代わりをする。
//   php -S 127.0.0.1:8080 -t <アプリのディレクトリ> scripts/dev-router.php

if (PHP_SAPI !== 'cli-server') {
    http_response_code(404);
    exit;
}

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if (preg_match('#/files/([0-9a-f]{64}\.(png|jpg|gif|webp))$#', $path, $m)) {
    $dir = getenv('MARKDAWN2_DATA_DIR') ?: '/var/lib/markdawn2';
    $file = rtrim($dir, '/') . '/files/' . $m[1];
    if (!is_file($file)) {
        http_response_code(404);
        exit;
    }
    $types = ['png' => 'image/png', 'jpg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp'];
    header('Content-Type: ' . $types[$m[2]]);
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'");
    header('Cache-Control: private, max-age=31536000, immutable');
    readfile($file);
    exit;
}
// それ以外は組み込みサーバの通常の処理に任せる
return false;
