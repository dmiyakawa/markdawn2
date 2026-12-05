<?php
declare(strict_types=1);

final class HttpError extends Exception
{
    public function __construct(
        public readonly int $status,
        public readonly string $errorCode,
        string $message,
        public readonly array $extra = [],
    ) {
        parent::__construct($message);
    }
}

function send_json(int $status, mixed $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
}

/**
 * ログインしている人のメールアドレス。
 * 本番では mod_auth_openidc が REMOTE_USER を入れる。
 * PHP の組み込みサーバ(開発とテスト)のときだけ、環境変数 MARKDAWN2_DEV_USER で代わりを指定できる。
 */
function current_user(): string
{
    $user = $_SERVER['REMOTE_USER'] ?? '';
    if ($user === '' && PHP_SAPI === 'cli-server') {
        $user = (string)getenv('MARKDAWN2_DEV_USER');
    }
    if ($user === '') {
        throw new HttpError(401, 'unauthenticated', 'ログインしていません');
    }
    return $user;
}

/**
 * 状態を変えるリクエストの CSRF 対策。
 * 独自ヘッダーは他のサイトのフォームや単純なリクエストでは付けられない。
 */
function require_csrf_header(): void
{
    if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'markdawn2') {
        throw new HttpError(403, 'csrf', 'X-Requested-With ヘッダーがありません');
    }
}

function read_json_body(): array
{
    $type = $_SERVER['CONTENT_TYPE'] ?? '';
    if (!preg_match('#^application/json\b#i', $type)) {
        throw new HttpError(415, 'unsupported_media_type', 'Content-Type は application/json にしてください');
    }
    $raw = file_get_contents('php://input');
    try {
        $data = json_decode($raw === false ? '' : $raw, true, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new HttpError(400, 'invalid_json', 'JSON として読めません');
    }
    if (!is_array($data) || array_is_list($data) && $data !== []) {
        throw new HttpError(400, 'invalid_json', 'JSON のオブジェクトを送ってください');
    }
    return $data;
}

/** 必須でない整数 ID(null 可)を取り出す */
function opt_id(array $data, string $key): ?int
{
    if (!array_key_exists($key, $data) || $data[$key] === null) {
        return null;
    }
    if (!is_int($data[$key]) || $data[$key] <= 0) {
        throw new HttpError(400, 'invalid_field', "$key は正の整数か null にしてください");
    }
    return $data[$key];
}

function req_int(array $data, string $key, int $min = 0): int
{
    if (!isset($data[$key]) || !is_int($data[$key]) || $data[$key] < $min) {
        throw new HttpError(400, 'invalid_field', "$key は $min 以上の整数にしてください");
    }
    return $data[$key];
}

function req_string(array $data, string $key, int $maxBytes): string
{
    if (!isset($data[$key]) || !is_string($data[$key])) {
        throw new HttpError(400, 'invalid_field', "$key は文字列にしてください");
    }
    if (strlen($data[$key]) > $maxBytes) {
        throw new HttpError(413, 'too_large', "$key が長すぎます");
    }
    if (!mb_check_encoding($data[$key], 'UTF-8')) {
        throw new HttpError(400, 'invalid_field', "$key が UTF-8 ではありません");
    }
    return $data[$key];
}
