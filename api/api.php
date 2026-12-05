<?php
declare(strict_types=1);

// API の入口。パスは PATH_INFO で受ける(例: api.php/pages/3)。
// Apache の書き換え設定を要らなくするため。

require __DIR__ . '/lib/http.php';
require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/pages.php';
require __DIR__ . '/lib/images.php';
require __DIR__ . '/lib/search.php';

/** 200 以外を返したいときに処理が返す */
final class Reply
{
    public function __construct(public readonly int $status, public readonly mixed $body = null)
    {
    }
}

/**
 * [メソッド, パスの正規表現, 処理]。処理は正規表現の名前付きグループを受け取る。
 * GET 以外は CSRF ヘッダーを要求する。
 */
function routes(): array
{
    $json = fn() => read_json_body();
    return [
        ['GET', '#^pages$#', fn() => list_pages()],
        ['POST', '#^pages$#', fn() => new Reply(201, create_page($json(), current_user()))],
        ['GET', '#^pages/(?<id>\d+)$#', fn($m) => get_page((int)$m['id'])],
        ['PUT', '#^pages/(?<id>\d+)$#', fn($m) => update_page((int)$m['id'], $json(), current_user())],
        ['DELETE', '#^pages/(?<id>\d+)$#', function ($m) {
            trash_page((int)$m['id']);
            return new Reply(204);
        }],
        ['POST', '#^pages/(?<id>\d+)/move$#', fn($m) => move_page((int)$m['id'], $json())],
        ['POST', '#^pages/(?<id>\d+)/restore$#', fn($m) => restore_page((int)$m['id'])],
        ['GET', '#^pages/(?<id>\d+)/revisions$#', fn($m) => list_revisions((int)$m['id'])],
        ['GET', '#^revisions/(?<id>\d+)$#', fn($m) => get_revision((int)$m['id'])],
        ['POST', '#^revisions/(?<id>\d+)/restore$#', fn($m) => restore_revision((int)$m['id'], $json(), current_user())],
        ['GET', '#^search$#', fn() => search_pages(is_string($_GET['q'] ?? null) ? $_GET['q'] : '')],
        ['POST', '#^images$#', fn() => new Reply(201, upload_image(current_user()))],
        ['GET', '#^trash$#', fn() => list_trash()],
        ['DELETE', '#^trash/(?<id>\d+)$#', function ($m) {
            purge_page((int)$m['id']);
            return new Reply(204);
        }],
    ];
}

function dispatch(string $method, string $path): void
{
    $allowed = [];
    foreach (routes() as [$routeMethod, $pattern, $handler]) {
        if (!preg_match($pattern, $path, $m)) {
            continue;
        }
        if ($routeMethod !== $method) {
            $allowed[] = $routeMethod;
            continue;
        }
        current_user();
        if ($method !== 'GET') {
            require_csrf_header();
        }
        $result = $handler($m);
        $reply = $result instanceof Reply ? $result : new Reply(200, $result);
        if ($reply->status === 204) {
            http_response_code(204);
            return;
        }
        send_json($reply->status, $reply->body);
        return;
    }
    if ($allowed !== []) {
        header('Allow: ' . implode(', ', array_unique($allowed)));
        throw new HttpError(405, 'method_not_allowed', 'このメソッドは使えません');
    }
    throw new HttpError(404, 'not_found', 'API がありません');
}

try {
    dispatch($_SERVER['REQUEST_METHOD'] ?? 'GET', trim($_SERVER['PATH_INFO'] ?? '', '/'));
} catch (HttpError $e) {
    send_json($e->status, ['error' => ['code' => $e->errorCode, 'message' => $e->getMessage()] + $e->extra]);
} catch (Throwable $e) {
    error_log('markdawn2: ' . $e);
    send_json(500, ['error' => ['code' => 'internal', 'message' => 'サーバ内部のエラーです']]);
}
