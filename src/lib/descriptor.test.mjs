import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { parsePlaybackDescriptor, resolvePath, youtubeMediaId, canReuseSource } = await loadTs('./descriptor.ts');

const apiBase = 'https://videoplayer.example';
const mediaId = 'youtube:video:video:dQw4w9WgXcQ';
const expected = { apiBase, mediaId };
const body = (source) => JSON.stringify({ source });
const fileUrl = `${apiBase}/stream/file/video/dQw4w9WgXcQ?exp=1&sig=abc`;

test('サービスと同じオリジン・頼んだ動画の再生元だけを通し、余計なフィールドは捨てる', () => {
    assert.deepEqual(
        parsePlaybackDescriptor(body({ id: mediaId, url: fileUrl, type: 'file', headers: { cookie: 'x' } }), expected),
        { url: fileUrl, type: 'file', id: mediaId },
    );
    const hls = `${apiBase}/stream/abc/master.m3u8`;
    assert.deepEqual(parsePlaybackDescriptor(body({ id: mediaId, url: hls, type: 'hls' }), expected), {
        url: hls,
        type: 'hls',
        id: mediaId,
    });
    // API の URL にパスや末尾のスラッシュがあってもオリジンで比べる
    assert.ok(
        parsePlaybackDescriptor(body({ id: mediaId, url: fileUrl, type: 'file' }), {
            apiBase: `${apiBase}/api/`,
            mediaId,
        }),
    );
});

test('別のオリジン・別の動画・知らない方式の再生元は通さない', () => {
    const rejected = [
        { id: mediaId, url: 'https://evil.example/a.mp4', type: 'file' },
        { id: mediaId, url: 'https://sub.videoplayer.example/a.mp4', type: 'file' },
        { id: mediaId, url: 'https://videoplayer.example:8443/a.mp4', type: 'file' },
        { id: mediaId, url: 'http://videoplayer.example/a.mp4', type: 'file' },
        { id: mediaId, url: 'https://videoplayer.example.evil.example/a.mp4', type: 'file' },
        { id: 'youtube:video:audio:dQw4w9WgXcQ', url: fileUrl, type: 'file' },
        { id: 'youtube:live:video:dQw4w9WgXcQ', url: fileUrl, type: 'file' },
        { id: 'youtube:video:video:other', url: fileUrl, type: 'file' },
        { url: fileUrl, type: 'file' },
        { id: mediaId, url: fileUrl, type: 'auto' },
        { id: mediaId, url: fileUrl },
        { id: mediaId, url: 42, type: 'file' },
        { id: mediaId, url: 'not a url', type: 'file' },
        { id: mediaId, url: '/stream/file/video/x', type: 'file' },
    ];
    for (const source of rejected)
        assert.equal(parsePlaybackDescriptor(body(source), expected), null, JSON.stringify(source));
});

test('JSON でない・形の違う応答は通さない', () => {
    for (const text of [
        '',
        'not json',
        'null',
        '[]',
        '"x"',
        '{}',
        '{"source":null}',
        '{"source":[]}',
        '{"source":"x"}',
    ]) {
        assert.equal(parsePlaybackDescriptor(text, expected), null, text);
    }
});

test('オリジンが "null" になるスキーム同士を同じオリジンとみなさない', () => {
    for (const scheme of ['javascript:alert(1)', 'data:video/mp4;base64,AAAA', 'blob:null/abc']) {
        assert.equal(
            parsePlaybackDescriptor(body({ id: mediaId, url: scheme, type: 'file' }), { apiBase: 'data:x', mediaId }),
            null,
            scheme,
        );
    }
});

test('ID はサービス（stream.py）と同じ形、/resolve のパスは動画 ID を URL の部品として埋める', () => {
    assert.equal(youtubeMediaId('live', 'audio', 'abc123'), 'youtube:live:audio:abc123');
    assert.equal(resolvePath('dQw4w9WgXcQ', 'video', 'audio'), '/resolve/dQw4w9WgXcQ?mode=video&presentation=audio');
    assert.equal(
        resolvePath('../session?x=1', 'live', 'video'),
        '/resolve/..%2Fsession%3Fx%3D1?mode=live&presentation=video',
    );
});

test('受け取った再生元は、ファイルなら期限まで十分あるとき、HLS なら受け取ってすぐのときだけ送り直す', () => {
    const now = 1_700_000_000_000;
    const minute = 60_000;
    const file = (expSeconds) => ({
        url: `${apiBase}/stream/file/video/x?exp=${expSeconds}&sig=abc`,
        type: 'file',
        id: mediaId,
    });
    const hls = { url: `${apiBase}/stream/abcdefghijklmnopqrstuvwx/master.m3u8`, type: 'hls', id: mediaId };
    // ファイル: 期限（exp 秒）までの残りで決める。受け取ってからの時間は見ない
    assert.equal(canReuseSource(file(now / 1000 + 6 * 60 * 60), now - 2 * 60 * minute, now), true);
    assert.equal(canReuseSource(file(now / 1000 + 11 * 60), now, now), true);
    assert.equal(canReuseSource(file(now / 1000 + 9 * 60), now, now), false);
    assert.equal(canReuseSource(file(now / 1000 - 1), now - minute, now), false);
    // HLS（サービスのセッションは 5 分使われないと消える）
    assert.equal(canReuseSource(hls, now - 3 * minute, now), true);
    assert.equal(canReuseSource(hls, now - 5 * minute, now), false);
    // exp の無い・読めないファイルは HLS と同じく時間で決める
    for (const url of [`${apiBase}/a.mp4`, `${apiBase}/a.mp4?exp=soon`, `${apiBase}/a.mp4?exp=-5`, 'not a url']) {
        assert.equal(canReuseSource({ url, type: 'file', id: mediaId }, now - minute, now), true, url);
        assert.equal(canReuseSource({ url, type: 'file', id: mediaId }, now - 10 * minute, now), false, url);
    }
});

test('時計が戻った・壊れた時刻では使い回さない', () => {
    const now = 1_700_000_000_000;
    const hls = { url: `${apiBase}/stream/abc/master.m3u8`, type: 'hls', id: mediaId };
    const file = { url: `${apiBase}/stream/file/video/x?exp=${now / 1000 + 3600}&sig=a`, type: 'file', id: mediaId };
    for (const source of [hls, file]) {
        assert.equal(canReuseSource(source, now + 1000, now), false);
        assert.equal(canReuseSource(source, Number.NaN, now), false);
        assert.equal(canReuseSource(source, now, Number.NaN), false);
        assert.equal(canReuseSource(source, Number.NEGATIVE_INFINITY, now), false);
    }
});
