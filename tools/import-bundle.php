<?php
declare(strict_types=1);

// 一括取り込み(F14)。「束」(pages.json と files/)を DB と画像ディレクトリに入れる。
// 形式と手順は docs/design.md の「一括取り込み」を参照。
// 使い方: php import-bundle.php [--lib <lib のディレクトリ>] [--dry-run] <束のディレクトリ>
//   本番では www-data として実行する: sudo -u www-data php import-bundle.php --lib /var/www/html/restricted/markdawn2/lib <束>
//   データディレクトリは API と同じく MARKDAWN2_DATA_DIR(なければ /var/lib/markdawn2)。

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

const IMPORT_PAGE_PREFIX = 'markdawn2-import:page/';
const IMPORT_FILE_PREFIX = 'markdawn2-import:file/';

function usage(string $message): never
{
    fwrite(STDERR, "$message\n使い方: php import-bundle.php [--lib <lib のディレクトリ>] [--dry-run] <束のディレクトリ>\n");
    exit(2);
}

/** 束を読み、形を確かめて返す。親が子より前にあること、key が重ならないことも確かめる */
function read_bundle(string $dir): array
{
    $raw = @file_get_contents("$dir/pages.json");
    if ($raw === false) {
        throw new RuntimeException("$dir/pages.json を読めません");
    }
    $data = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
    if (!is_array($data) || !is_string($data['title'] ?? null) || trim($data['title']) === '') {
        throw new RuntimeException('pages.json の title(最上位ページの題)がありません');
    }
    if (!is_string($data['user'] ?? null) || $data['user'] === '') {
        throw new RuntimeException('pages.json の user(作成者として記録する名前)がありません');
    }
    if (!is_array($data['pages'] ?? null) || !array_is_list($data['pages'])) {
        throw new RuntimeException('pages.json の pages は配列にしてください');
    }
    $seen = [];
    foreach ($data['pages'] as $i => $p) {
        $where = "pages[$i]";
        if (!is_array($p) || !is_string($p['key'] ?? null) || $p['key'] === '') {
            throw new RuntimeException("$where の key がありません");
        }
        if (isset($seen[$p['key']])) {
            throw new RuntimeException("$where の key が重なっています: {$p['key']}");
        }
        $parent = $p['parent'] ?? null;
        if ($parent !== null && (!is_string($parent) || !isset($seen[$parent]))) {
            throw new RuntimeException("$where の parent が、それより前のページの key ではありません");
        }
        foreach (['title' => TITLE_MAX_BYTES, 'body' => BODY_MAX_BYTES] as $field => $max) {
            if (!is_string($p[$field] ?? null) || !mb_check_encoding($p[$field], 'UTF-8')) {
                throw new RuntimeException("$where の $field は UTF-8 の文字列にしてください");
            }
            if (strlen($p[$field]) > $max) {
                throw new RuntimeException("$where の $field が長すぎます");
            }
        }
        $seen[$p['key']] = true;
    }
    return $data;
}

/**
 * 束を取り込む。最上位ページの ID と件数を返す。
 * $dryRun なら最後にロールバックする(画像のファイルだけは files/ に残る)。
 */
function import_bundle(string $dir, bool $dryRun): array
{
    $bundle = read_bundle($dir);
    $user = $bundle['user'];
    $pdo = db();
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $st = $pdo->prepare('SELECT id FROM pages WHERE parent_id IS NULL AND deleted_at IS NULL AND title = ?');
        $st->execute([$bundle['title']]);
        if ($st->fetchColumn() !== false) {
            throw new RuntimeException("最上位に「{$bundle['title']}」が既にあります。二重の取り込みを避けるため止めます");
        }

        // 画像を保存し、仮のリンク先を本物の URL に置き換える
        $fileUrls = [];
        $resolveFile = function (string $name) use ($dir, $user, &$fileUrls): string {
            if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]*$/', $name)) {
                throw new RuntimeException("画像の名前に使えない文字があります: $name");
            }
            if (!isset($fileUrls[$name])) {
                $path = "$dir/files/$name";
                if (!is_file($path)) {
                    throw new RuntimeException("画像がありません: files/$name");
                }
                try {
                    $fileUrls[$name] = store_image($path, $user, false)['url'];
                } catch (HttpError $e) {
                    throw new RuntimeException("files/$name: " . $e->getMessage(), 0, $e);
                }
            }
            return $fileUrls[$name];
        };

        $now = now_utc();
        $insert = $pdo->prepare(
            'INSERT INTO pages (parent_id, position, title, body, created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $insert->execute([null, position_at_end($pdo, null), $bundle['title'], '', $now, $now, $user, $user]);
        $rootId = (int)$pdo->lastInsertId();

        // 1 回目: ページを作り、key と ID の対応を得る。本文のページへのリンクはまだ仮のまま
        $ids = [];
        $nextPosition = [];
        $bodies = [];
        foreach ($bundle['pages'] as $p) {
            $parentId = $p['parent'] === null ? $rootId : $ids[$p['parent']];
            $position = $nextPosition[$parentId] = ($nextPosition[$parentId] ?? 0) + 1;
            $body = preg_replace_callback(
                '#' . preg_quote(IMPORT_FILE_PREFIX, '#') . '([^\s)"\'<>]+)#',
                fn($m) => $resolveFile($m[1]),
                $p['body'],
            );
            $insert->execute([$parentId, (float)$position, $p['title'], '', $now, $now, $user, $user]);
            $ids[$p['key']] = (int)$pdo->lastInsertId();
            $bodies[$p['key']] = $body;
        }

        // 2 回目: ページへのリンクを #/p/<id> にして本文を入れる
        $update = $pdo->prepare('UPDATE pages SET body = ? WHERE id = ?');
        foreach ($bodies as $key => $body) {
            $body = preg_replace_callback(
                '#' . preg_quote(IMPORT_PAGE_PREFIX, '#') . '([^\s)"\'<>]+)#',
                function ($m) use ($ids, $key) {
                    $target = rawurldecode($m[1]);
                    if (!isset($ids[$target])) {
                        throw new RuntimeException("ページ $key の本文が、ないページを指しています: $target");
                    }
                    return '#/p/' . $ids[$target];
                },
                $body,
            );
            if (strlen($body) > BODY_MAX_BYTES) {
                throw new RuntimeException("ページ $key の本文が長すぎます");
            }
            if ($body !== '') {
                $update->execute([$body, $ids[$key]]);
            }
        }

        $pdo->exec($dryRun ? 'ROLLBACK' : 'COMMIT');
        return ['root_id' => $rootId, 'pages' => count($ids), 'images' => count($fileUrls)];
    } catch (Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }
}

$args = array_slice($argv, 1);
$lib = __DIR__ . '/../api/lib';
$dryRun = false;
$dir = null;
while ($args !== []) {
    $a = array_shift($args);
    if ($a === '--lib') {
        $lib = array_shift($args) ?? usage('--lib の後にディレクトリを指定してください');
    } elseif ($a === '--dry-run') {
        $dryRun = true;
    } elseif (str_starts_with($a, '-')) {
        usage("知らないオプションです: $a");
    } elseif ($dir === null) {
        $dir = rtrim($a, '/');
    } else {
        usage('束のディレクトリは 1 つだけ指定してください');
    }
}
if ($dir === null) {
    usage('束のディレクトリを指定してください');
}
foreach (['http', 'db', 'pages', 'images'] as $name) {
    require "$lib/$name.php";
}

try {
    $r = import_bundle($dir, $dryRun);
} catch (Throwable $e) {
    fwrite(STDERR, '取り込めませんでした: ' . $e->getMessage() . "\n");
    exit(1);
}
printf(
    "%s: 最上位ページ #/p/%d の下に %d ページ、画像 %d 枚\n",
    $dryRun ? '確認のみ(ロールバックしました)' : '取り込みました',
    $r['root_id'],
    $r['pages'],
    $r['images'],
);
