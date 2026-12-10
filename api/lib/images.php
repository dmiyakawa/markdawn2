<?php
declare(strict_types=1);

/** 1枚の上限。PHP 側の upload_max_filesize / post_max_size もこれより大きくしておくこと(deploy/ の設定例を参照) */
const IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** 受け付ける画像の種類。SVG はスクリプトを含められるので受け付けない */
const IMAGE_TYPES = [
    IMAGETYPE_PNG => ['ext' => 'png', 'mime' => 'image/png'],
    IMAGETYPE_JPEG => ['ext' => 'jpg', 'mime' => 'image/jpeg'],
    IMAGETYPE_GIF => ['ext' => 'gif', 'mime' => 'image/gif'],
    IMAGETYPE_WEBP => ['ext' => 'webp', 'mime' => 'image/webp'],
];

function files_dir(): string
{
    return data_dir() . '/files';
}

/**
 * multipart の file 欄で受け取った画像を保存し、本文に書く URL を返す。
 * 種類はファイル名や Content-Type ではなく中身で判定する。
 * ファイル名は中身の SHA-256 なので、同じ画像を何度送っても1つにまとまる。
 */
function upload_image(string $user): array
{
    $contentLength = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    $postMax = ini_bytes((string)ini_get('post_max_size'));
    if ($postMax > 0 && $contentLength > $postMax) {
        // post_max_size を超えると PHP は $_FILES を空にするので、ここで理由を返す
        throw new HttpError(413, 'too_large', '画像が大きすぎます');
    }
    $file = $_FILES['file'] ?? null;
    if (!is_array($file) || is_array($file['error'] ?? null)) {
        throw new HttpError(400, 'no_file', 'file 欄に画像を1つ入れて送ってください');
    }
    switch ($file['error']) {
        case UPLOAD_ERR_OK:
            break;
        case UPLOAD_ERR_INI_SIZE:
        case UPLOAD_ERR_FORM_SIZE:
            throw new HttpError(413, 'too_large', '画像が大きすぎます');
        case UPLOAD_ERR_NO_FILE:
            throw new HttpError(400, 'no_file', 'file 欄に画像を1つ入れて送ってください');
        default:
            throw new RuntimeException('アップロードの失敗: コード ' . $file['error']);
    }
    $tmp = (string)$file['tmp_name'];
    if (!is_uploaded_file($tmp)) {
        throw new HttpError(400, 'no_file', 'アップロードされたファイルではありません');
    }
    return store_image($tmp, $user, true);
}

/**
 * 画像ファイルを files/ に保存し、images に記録して、本文に書く URL などを返す。
 * $uploaded が true なら PHP が受け取ったアップロード(move_uploaded_file で移す)、
 * false ならサーバ上の普通のファイル(複製する。一括取り込みで使う)。
 */
function store_image(string $src, string $user, bool $uploaded): array
{
    $size = filesize($src);
    if ($size === false || $size === 0) {
        throw new HttpError(400, 'empty', '空のファイルです');
    }
    if ($size > IMAGE_MAX_BYTES) {
        throw new HttpError(413, 'too_large', '画像が大きすぎます(上限 ' . (IMAGE_MAX_BYTES >> 20) . 'MB)');
    }
    $info = @getimagesize($src);
    if ($info === false || !isset(IMAGE_TYPES[$info[2]])) {
        throw new HttpError(415, 'unsupported_image', 'PNG、JPEG、GIF、WebP の画像だけを受け付けます');
    }
    $type = IMAGE_TYPES[$info[2]];
    $sha = hash_file('sha256', $src);
    if ($sha === false) {
        throw new RuntimeException('ハッシュを計算できません');
    }
    $name = "$sha.{$type['ext']}";
    $dir = files_dir();
    if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
        throw new RuntimeException("$dir を作れません");
    }
    $dest = "$dir/$name";
    if (!is_file($dest)) {
        // 途中まで書いたファイルを見せないよう、同じディレクトリの一時名に置いてから名前を変える
        $partial = "$dir/.$name." . bin2hex(random_bytes(4));
        $placed = $uploaded ? move_uploaded_file($src, $partial) : copy($src, $partial);
        if (!$placed) {
            throw new RuntimeException('画像を保存できません');
        }
        chmod($partial, 0644);
        if (!rename($partial, $dest)) {
            @unlink($partial);
            throw new RuntimeException('画像を保存できません');
        }
    }
    $st = db()->prepare(
        'INSERT OR IGNORE INTO images (sha256, ext, mime, size, width, height, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $st->execute([$sha, $type['ext'], $type['mime'], $size, $info[0], $info[1], now_utc(), $user]);
    return [
        'url' => "files/$name",
        'sha256' => $sha,
        'mime' => $type['mime'],
        'size' => $size,
        'width' => $info[0],
        'height' => $info[1],
    ];
}

/** php.ini の "8M" のような値をバイト数にする */
function ini_bytes(string $v): int
{
    $v = trim($v);
    if ($v === '') {
        return 0;
    }
    $n = (int)$v;
    return match (strtolower(substr($v, -1))) {
        'g' => $n << 30,
        'm' => $n << 20,
        'k' => $n << 10,
        default => $n,
    };
}
