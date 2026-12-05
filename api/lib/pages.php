<?php
declare(strict_types=1);

const TITLE_MAX_BYTES = 1000;
const BODY_MAX_BYTES = 5 * 1024 * 1024;
/** 最後の履歴からこれ以上たっていれば、保存の前に今の内容を履歴に積む */
const REVISION_INTERVAL_SEC = 600;

const PAGE_COLUMNS = 'id, parent_id, position, title, body, version, created_at, updated_at, created_by, updated_by';

/** ゴミ箱に入っていないページを取る。なければ 404 */
function find_live_page(PDO $pdo, int $id): array
{
    $st = $pdo->prepare('SELECT ' . PAGE_COLUMNS . ' FROM pages WHERE id = ? AND deleted_at IS NULL');
    $st->execute([$id]);
    $page = $st->fetch();
    if ($page === false) {
        throw new HttpError(404, 'not_found', 'ページがありません');
    }
    return $page;
}

function list_pages(): array
{
    return db()->query(
        'SELECT id, parent_id, position, title, updated_at FROM pages
         WHERE deleted_at IS NULL ORDER BY parent_id, position, id'
    )->fetchAll();
}

function get_page(int $id): array
{
    return find_live_page(db(), $id);
}

function create_page(array $data, string $user): array
{
    $parentId = opt_id($data, 'parent_id');
    $title = array_key_exists('title', $data) ? req_string($data, 'title', TITLE_MAX_BYTES) : '';
    $body = array_key_exists('body', $data) ? req_string($data, 'body', BODY_MAX_BYTES) : '';

    return with_write_tx(function (PDO $pdo) use ($parentId, $title, $body, $user) {
        if ($parentId !== null) {
            find_live_page($pdo, $parentId);
        }
        $now = now_utc();
        $st = $pdo->prepare(
            'INSERT INTO pages (parent_id, position, title, body, created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $st->execute([$parentId, position_at_end($pdo, $parentId), $title, $body, $now, $now, $user, $user]);
        return find_live_page($pdo, (int)$pdo->lastInsertId());
    });
}

/**
 * 保存。base_version が今の版と違えば 409 を返し、今の内容を添える。
 * force が true なら版を照合せずに上書きする(衝突時に「こちらで上書き」を選んだとき)。
 * 上書きの前の内容は必ず履歴に残す。
 */
function update_page(int $id, array $data, string $user): array
{
    $title = req_string($data, 'title', TITLE_MAX_BYTES);
    $body = req_string($data, 'body', BODY_MAX_BYTES);
    $baseVersion = req_int($data, 'base_version', 1);
    $force = ($data['force'] ?? false) === true;

    return with_write_tx(function (PDO $pdo) use ($id, $title, $body, $baseVersion, $force, $user) {
        $current = find_live_page($pdo, $id);
        if (!$force && $current['version'] !== $baseVersion) {
            throw new HttpError(409, 'conflict', '他の場所で更新されています', ['current' => $current]);
        }
        if ($current['title'] === $title && $current['body'] === $body) {
            return $current;
        }
        if ($force || revision_due($pdo, $id)) {
            push_revision($pdo, $current);
        }
        $st = $pdo->prepare(
            'UPDATE pages SET title = ?, body = ?, version = version + 1, updated_at = ?, updated_by = ?
             WHERE id = ?'
        );
        $st->execute([$title, $body, now_utc(), $user, $id]);
        return find_live_page($pdo, $id);
    });
}

function revision_due(PDO $pdo, int $pageId): bool
{
    $st = $pdo->prepare('SELECT created_at FROM revisions WHERE page_id = ? ORDER BY id DESC LIMIT 1');
    $st->execute([$pageId]);
    $last = $st->fetchColumn();
    return $last === false || strtotime(now_utc()) - strtotime((string)$last) >= REVISION_INTERVAL_SEC;
}

function push_revision(PDO $pdo, array $page): void
{
    // 中身のない作りたてのページは履歴に残す意味がない
    if ($page['title'] === '' && $page['body'] === '') {
        return;
    }
    $st = $pdo->prepare(
        'INSERT INTO revisions (page_id, version, title, body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    );
    $st->execute([$page['id'], $page['version'], $page['title'], $page['body'], now_utc(), $page['updated_by']]);
}

/**
 * 親と並び順を変える。index は移動先の兄弟(自分を除く)の中での位置(0 始まり)。
 * 本文の版(version)は変えない。編集中の画面がサイドバーでの移動で衝突しないようにするため。
 */
function move_page(int $id, array $data): array
{
    $parentId = opt_id($data, 'parent_id');
    $index = req_int($data, 'index', 0);

    return with_write_tx(function (PDO $pdo) use ($id, $parentId, $index) {
        find_live_page($pdo, $id);
        if ($parentId !== null) {
            find_live_page($pdo, $parentId);
            if (in_array($id, ancestor_ids_including_self($pdo, $parentId), true)) {
                throw new HttpError(400, 'cycle', '自分自身やその子孫の下には移動できません');
            }
        }
        $position = position_at_index($pdo, $parentId, $index, $id);
        $st = $pdo->prepare('UPDATE pages SET parent_id = ?, position = ? WHERE id = ?');
        $st->execute([$parentId, $position, $id]);
        return find_live_page($pdo, $id);
    });
}

/** $id とその祖先の ID(根まで) */
function ancestor_ids_including_self(PDO $pdo, int $id): array
{
    $st = $pdo->prepare(
        'WITH RECURSIVE up(id, parent_id) AS (
             SELECT id, parent_id FROM pages WHERE id = ?
             UNION SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
         ) SELECT id FROM up'
    );
    $st->execute([$id]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

/** $id とその子孫の ID */
function subtree_ids(PDO $pdo, int $id): array
{
    $st = $pdo->prepare(
        'WITH RECURSIVE down(id) AS (
             SELECT ?
             UNION SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id
         ) SELECT id FROM down'
    );
    $st->execute([$id]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

function sibling_positions(PDO $pdo, ?int $parentId, ?int $excludeId): array
{
    $st = $pdo->prepare(
        'SELECT id, position FROM pages
         WHERE parent_id IS ? AND deleted_at IS NULL AND id IS NOT ?
         ORDER BY position, id'
    );
    $st->execute([$parentId, $excludeId]);
    return $st->fetchAll();
}

function position_at_end(PDO $pdo, ?int $parentId): float
{
    $siblings = sibling_positions($pdo, $parentId, null);
    return $siblings === [] ? 1.0 : (float)end($siblings)['position'] + 1.0;
}

/**
 * 兄弟の index 番目に入る position を求める。前後の中間値を使い、
 * 浮動小数点の精度が尽きて中間値が取れないときは兄弟を 1, 2, 3... に振り直す。
 */
function position_at_index(PDO $pdo, ?int $parentId, int $index, int $selfId): float
{
    for ($attempt = 0; $attempt < 2; $attempt++) {
        $siblings = sibling_positions($pdo, $parentId, $selfId);
        $n = count($siblings);
        $i = min($index, $n);
        if ($n === 0) {
            return 1.0;
        }
        if ($i === 0) {
            return (float)$siblings[0]['position'] - 1.0;
        }
        if ($i === $n) {
            return (float)$siblings[$n - 1]['position'] + 1.0;
        }
        $before = (float)$siblings[$i - 1]['position'];
        $after = (float)$siblings[$i]['position'];
        $mid = ($before + $after) / 2;
        if ($mid > $before && $mid < $after) {
            return $mid;
        }
        renumber_siblings($pdo, $siblings);
    }
    throw new RuntimeException('position を決められませんでした');
}

function renumber_siblings(PDO $pdo, array $siblings): void
{
    $st = $pdo->prepare('UPDATE pages SET position = ? WHERE id = ?');
    foreach ($siblings as $k => $s) {
        $st->execute([(float)($k + 1), $s['id']]);
    }
}

/** ページと子孫をゴミ箱へ。同じ deleted_at を付け、まとめて戻せるようにする */
function trash_page(int $id): void
{
    with_write_tx(function (PDO $pdo) use ($id) {
        find_live_page($pdo, $id);
        $ids = live_subtree_ids($pdo, $id);
        $st = $pdo->prepare(
            'UPDATE pages SET deleted_at = ? WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')'
        );
        $st->execute([now_utc(), ...$ids]);
    });
}

/** 子孫のうち、まだゴミ箱に入っていないもの(別の時に削除済みの子孫はそのまま残す) */
function live_subtree_ids(PDO $pdo, int $id): array
{
    $st = $pdo->prepare(
        'WITH RECURSIVE down(id) AS (
             SELECT ?
             UNION SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.deleted_at IS NULL
         ) SELECT id FROM down'
    );
    $st->execute([$id]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

/**
 * ゴミ箱の一覧。一緒に削除された子孫は出さず、削除操作の起点になったページだけを出す。
 */
function list_trash(): array
{
    return db()->query(
        'SELECT p.id, p.parent_id, p.title, p.deleted_at FROM pages p
         LEFT JOIN pages parent ON parent.id = p.parent_id
         WHERE p.deleted_at IS NOT NULL
           AND (parent.id IS NULL OR parent.deleted_at IS NULL OR parent.deleted_at <> p.deleted_at)
         ORDER BY p.deleted_at DESC, p.id'
    )->fetchAll();
}

/**
 * ゴミ箱から戻す。一緒に削除された子孫も戻す。
 * 親がゴミ箱の中や存在しないときは、一番上の階層の末尾に戻す。
 */
function restore_page(int $id): array
{
    return with_write_tx(function (PDO $pdo) use ($id) {
        $st = $pdo->prepare('SELECT id, parent_id, deleted_at FROM pages WHERE id = ? AND deleted_at IS NOT NULL');
        $st->execute([$id]);
        $page = $st->fetch();
        if ($page === false) {
            throw new HttpError(404, 'not_found', 'ゴミ箱にそのページはありません');
        }
        $st = $pdo->prepare(
            'WITH RECURSIVE down(id) AS (
                 SELECT ?
                 UNION SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.deleted_at = ?
             ) UPDATE pages SET deleted_at = NULL WHERE id IN (SELECT id FROM down)'
        );
        $st->execute([$id, $page['deleted_at']]);

        $parentId = $page['parent_id'];
        $parentAlive = false;
        if ($parentId !== null) {
            $st = $pdo->prepare('SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL');
            $st->execute([$parentId]);
            $parentAlive = $st->fetchColumn() !== false;
        }
        if (!$parentAlive) {
            $st = $pdo->prepare('UPDATE pages SET parent_id = NULL, position = ? WHERE id = ?');
            $st->execute([position_at_end($pdo, null), $id]);
        }
        return find_live_page($pdo, $id);
    });
}

/** ゴミ箱の中のページを、子孫ごと完全に消す */
function purge_page(int $id): void
{
    with_write_tx(function (PDO $pdo) use ($id) {
        $st = $pdo->prepare('SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NOT NULL');
        $st->execute([$id]);
        if ($st->fetchColumn() === false) {
            throw new HttpError(404, 'not_found', 'ゴミ箱にそのページはありません');
        }
        $ids = subtree_ids($pdo, $id);
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        // ゴミ箱に入っていない子孫がいるなら消さない(後から戻されたものを巻き込まない)
        $st = $pdo->prepare("SELECT COUNT(*) FROM pages WHERE id IN ($placeholders) AND deleted_at IS NULL");
        $st->execute($ids);
        if ((int)$st->fetchColumn() > 0) {
            throw new HttpError(409, 'has_live_descendants', 'ゴミ箱の外にある子ページがあるため消せません');
        }
        $pdo->prepare("DELETE FROM pages WHERE id IN ($placeholders)")->execute($ids);
    });
}

function list_revisions(int $pageId): array
{
    $pdo = db();
    find_live_page($pdo, $pageId);
    $st = $pdo->prepare(
        'SELECT id, page_id, version, title, created_at, created_by FROM revisions WHERE page_id = ? ORDER BY id DESC'
    );
    $st->execute([$pageId]);
    return $st->fetchAll();
}

/**
 * 履歴の版の内容に戻す。今の内容は履歴に積んでから置き換えるので、戻したこと自体も取り消せる。
 * base_version で、戻す操作をしている画面が最新の版を見ていることを確かめる。
 */
function restore_revision(int $revisionId, array $data, string $user): array
{
    $baseVersion = req_int($data, 'base_version', 1);
    return with_write_tx(function (PDO $pdo) use ($revisionId, $baseVersion, $user) {
        $rev = get_revision($revisionId);
        $current = find_live_page($pdo, (int)$rev['page_id']);
        if ($current['version'] !== $baseVersion) {
            throw new HttpError(409, 'conflict', '他の場所で更新されています', ['current' => $current]);
        }
        if ($current['title'] === $rev['title'] && $current['body'] === $rev['body']) {
            return $current;
        }
        push_revision($pdo, $current);
        $st = $pdo->prepare(
            'UPDATE pages SET title = ?, body = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?'
        );
        $st->execute([$rev['title'], $rev['body'], now_utc(), $user, $current['id']]);
        return find_live_page($pdo, $current['id']);
    });
}

function get_revision(int $id): array
{
    $st = db()->prepare('SELECT id, page_id, version, title, body, created_at, created_by FROM revisions WHERE id = ?');
    $st->execute([$id]);
    $rev = $st->fetch();
    if ($rev === false) {
        throw new HttpError(404, 'not_found', '履歴がありません');
    }
    return $rev;
}
