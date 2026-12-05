<?php
declare(strict_types=1);

/**
 * データディレクトリ。本番では /var/lib/markdawn2。
 * テストや開発では環境変数 MARKDAWN2_DATA_DIR で差し替える。
 */
function data_dir(): string
{
    $dir = getenv('MARKDAWN2_DATA_DIR');
    return ($dir !== false && $dir !== '') ? rtrim($dir, '/') : '/var/lib/markdawn2';
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo !== null) {
        return $pdo;
    }
    $pdo = new PDO('sqlite:' . data_dir() . '/markdawn2.sqlite', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $pdo->exec('PRAGMA busy_timeout = 5000');
    $pdo->exec('PRAGMA journal_mode = WAL');
    $pdo->exec('PRAGMA foreign_keys = ON');
    migrate($pdo);
    return $pdo;
}

/**
 * スキーマの移行。PRAGMA user_version に適用済みの番号を持つ。
 * 移行は追加のみで、適用済みのものは書き換えない。
 */
function migrations(): array
{
    return [
        1 => [
            'CREATE TABLE pages (
                id          INTEGER PRIMARY KEY,
                parent_id   INTEGER REFERENCES pages(id),
                position    REAL    NOT NULL,
                title       TEXT    NOT NULL DEFAULT \'\',
                body        TEXT    NOT NULL DEFAULT \'\',
                version     INTEGER NOT NULL DEFAULT 1,
                created_at  TEXT    NOT NULL,
                updated_at  TEXT    NOT NULL,
                created_by  TEXT    NOT NULL,
                updated_by  TEXT    NOT NULL,
                deleted_at  TEXT
            )',
            'CREATE INDEX pages_parent ON pages(parent_id, position)',
            'CREATE TABLE revisions (
                id          INTEGER PRIMARY KEY,
                page_id     INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
                version     INTEGER NOT NULL,
                title       TEXT    NOT NULL,
                body        TEXT    NOT NULL,
                created_at  TEXT    NOT NULL,
                created_by  TEXT    NOT NULL
            )',
            'CREATE INDEX revisions_page ON revisions(page_id, id)',
            'CREATE TABLE images (
                sha256      TEXT PRIMARY KEY,
                ext         TEXT    NOT NULL,
                mime        TEXT    NOT NULL,
                size        INTEGER NOT NULL,
                width       INTEGER,
                height      INTEGER,
                created_at  TEXT    NOT NULL,
                created_by  TEXT    NOT NULL
            )',
            "CREATE VIRTUAL TABLE pages_fts USING fts5(
                title, body, content='pages', content_rowid='id', tokenize='trigram'
            )",
            'CREATE TRIGGER pages_ai AFTER INSERT ON pages BEGIN
                INSERT INTO pages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
            END',
            "CREATE TRIGGER pages_ad AFTER DELETE ON pages BEGIN
                INSERT INTO pages_fts(pages_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
            END",
            "CREATE TRIGGER pages_au AFTER UPDATE OF title, body ON pages BEGIN
                INSERT INTO pages_fts(pages_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
                INSERT INTO pages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
            END",
        ],
    ];
}

function migrate(PDO $pdo): void
{
    $all = migrations();
    $latest = max(array_keys($all));
    if ((int)$pdo->query('PRAGMA user_version')->fetchColumn() >= $latest) {
        return;
    }
    // 同時に来た最初のリクエスト同士が二重に移行しないよう、書き込みロックを取ってから確かめ直す
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $current = (int)$pdo->query('PRAGMA user_version')->fetchColumn();
        foreach ($all as $version => $statements) {
            if ($version <= $current) {
                continue;
            }
            foreach ($statements as $sql) {
                $pdo->exec($sql);
            }
            $pdo->exec('PRAGMA user_version = ' . (int)$version);
        }
        $pdo->exec('COMMIT');
    } catch (Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }
}

/** UTC の ISO 8601 文字列(秒まで)。文字列の大小比較で時刻の前後がわかる */
function now_utc(): string
{
    return gmdate('Y-m-d\TH:i:s\Z');
}

/**
 * 書き込みロックを取ってトランザクションを実行する。
 * 読んでから書くまでの間に他のリクエストが割り込まないようにするため、常に IMMEDIATE で始める。
 */
function with_write_tx(callable $fn): mixed
{
    $pdo = db();
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $result = $fn($pdo);
        $pdo->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }
}
