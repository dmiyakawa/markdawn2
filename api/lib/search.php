<?php
declare(strict_types=1);

const SEARCH_LIMIT = 50;
const SNIPPET_CHARS = 40;

/**
 * 全文検索(F7)。空白で区切った語をすべて含むページを返す。
 * 3文字以上の語は FTS5(trigram)で、2文字以下の語は trigram では引けないので LIKE で探す。
 */
function search_pages(string $q): array
{
    $terms = array_values(array_filter(
        preg_split('/[\s　]+/u', trim($q)) ?: [],
        fn($t) => $t !== '',
    ));
    if ($terms === []) {
        return [];
    }
    $terms = array_slice($terms, 0, 10);
    $ftsTerms = array_filter($terms, fn($t) => mb_strlen($t) >= 3);
    $likeTerms = array_filter($terms, fn($t) => mb_strlen($t) < 3);

    $where = ['p.deleted_at IS NULL'];
    $params = [];
    $from = 'pages p';
    $order = 'p.updated_at DESC';
    if ($ftsTerms !== []) {
        // 語ごとに "..." で囲み、FTS の演算子として解釈させない。並べると AND になる
        $match = implode(' ', array_map(fn($t) => '"' . str_replace('"', '""', $t) . '"', $ftsTerms));
        $from = 'pages_fts f JOIN pages p ON p.id = f.rowid';
        $where[] = 'pages_fts MATCH ?';
        $params[] = $match;
        $order = 'bm25(pages_fts, 5.0, 1.0), p.updated_at DESC';
    }
    foreach ($likeTerms as $t) {
        $like = '%' . addcslashes($t, '%_\\') . '%';
        $where[] = "(p.title LIKE ? ESCAPE '\\' OR p.body LIKE ? ESCAPE '\\')";
        $params[] = $like;
        $params[] = $like;
    }
    $st = db()->prepare(
        "SELECT p.id, p.parent_id, p.title, p.body, p.updated_at FROM $from
         WHERE " . implode(' AND ', $where) . " ORDER BY $order LIMIT " . SEARCH_LIMIT
    );
    $st->execute($params);
    $out = [];
    foreach ($st->fetchAll() as $row) {
        $out[] = [
            'id' => $row['id'],
            'parent_id' => $row['parent_id'],
            'title' => $row['title'],
            'snippet' => make_snippet($row['body'], $terms),
            'updated_at' => $row['updated_at'],
        ];
    }
    return $out;
}

/** 本文の中で最初に見つかった語の前後を切り出す。どれも本文になければ冒頭を返す */
function make_snippet(string $body, array $terms): string
{
    $text = preg_replace('/\s+/u', ' ', $body) ?? $body;
    $pos = null;
    foreach ($terms as $t) {
        $p = mb_stripos($text, $t);
        if ($p !== false && ($pos === null || $p < $pos)) {
            $pos = $p;
        }
    }
    $start = max(0, ($pos ?? 0) - SNIPPET_CHARS);
    $snippet = mb_substr($text, $start, SNIPPET_CHARS * 3);
    return ($start > 0 ? '…' : '') . $snippet . ($start + SNIPPET_CHARS * 3 < mb_strlen($text) ? '…' : '');
}
