import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { parseMediaLink, linkToUrl, linkMediaId, liveFromInfo, withLiveFromInfo, linkProblemText, MAX_LINK_LENGTH } =
    await loadTs('./link.ts');

const ID = 'dQw4w9WgXcQ';
const youtube = (videoId, live = false) => ({ ok: true, link: { kind: 'youtube', videoId, live } });
const direct = (url, type) => ({ ok: true, link: { kind: 'direct', url, type } });
const problem = (reason) => ({ ok: false, problem: reason });

test('YouTube の URL はどの形でも動画 ID にし、/live/ だけをライブにする', () => {
    const cases = [
        [`https://www.youtube.com/watch?v=${ID}`, youtube(ID)],
        [`https://www.youtube.com/watch?feature=share&v=${ID}&list=PL123`, youtube(ID)],
        [`https://youtu.be/${ID}?si=abc&t=42`, youtube(ID)],
        [`https://m.youtube.com/watch?v=${ID}`, youtube(ID)],
        [`https://music.youtube.com/watch?v=${ID}`, youtube(ID)],
        [`https://www.youtube.com/shorts/${ID}`, youtube(ID)],
        [`https://www.youtube-nocookie.com/embed/${ID}?autoplay=1`, youtube(ID)],
        [`https://www.youtube.com/live/${ID}?si=xyz`, youtube(ID, true)],
        [`youtube.com/watch?v=${ID}`, youtube(ID)],
        [`youtu.be/${ID}`, youtube(ID)],
        [`HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`, youtube(ID)],
        [`http://www.youtube.com/watch?v=${ID}`, youtube(ID)],
        [`   https://youtu.be/${ID}\n`, youtube(ID)],
        [ID, youtube(ID)],
    ];
    for (const [input, expected] of cases) assert.deepEqual(parseMediaLink(input), expected, input);
});

test('YouTube でないホストは、?v= や youtu.be を含んでいても動画ファイルとして読む', () => {
    const cases = [
        ['https://cdn.example.com/a/b.mp4', 'file'],
        ['https://cdn.example.com/a/B.WebM', 'file'],
        ['https://cdn.example.com/live/index.m3u8?token=x', 'hls'],
        ['https://cdn.example.com/stream?id=1', 'auto'],
        [`https://cdn.example.com/video.mp4?v=${ID}`, 'file'],
        [`https://youtube.com.evil.example/watch?v=${ID}`, 'auto'],
        [`https://evil.example/youtu.be/${ID}`, 'auto'],
        [`https://notyoutube.com/watch?v=${ID}`, 'auto'],
    ];
    for (const [input, type] of cases) assert.deepEqual(parseMediaLink(input), direct(input, type), input);
    assert.deepEqual(parseMediaLink('cdn.example.com/a.mp4'), direct('https://cdn.example.com/a.mp4', 'file'));
});

test('スキームを省いた「ホスト:ポート」はスキームと取り違えず https で読む', () => {
    assert.deepEqual(parseMediaLink('example.com:8443/a.mp4'), direct('https://example.com:8443/a.mp4', 'file'));
    assert.deepEqual(
        parseMediaLink('cdn.example.com:443/live/index.m3u8'),
        direct('https://cdn.example.com/live/index.m3u8', 'hls'),
    );
    assert.deepEqual(parseMediaLink('example.com:8443'), direct('https://example.com:8443/', 'auto'));
    assert.deepEqual(parseMediaLink(`youtube.com:443/watch?v=${ID}`), youtube(ID));
    // https を書けば今までどおり
    assert.deepEqual(
        parseMediaLink('https://example.com:8443/a.mp4'),
        direct('https://example.com:8443/a.mp4', 'file'),
    );
    // ポートでないものは URL にならない
    assert.equal(parseMediaLink('example.com:abc/a.mp4').ok, false);
});

test('動画 ID だけの入力は 11 文字のときだけ YouTube にする', () => {
    assert.deepEqual(parseMediaLink(ID), youtube(ID));
    assert.deepEqual(parseMediaLink('a-b_c-d_e-f'), youtube('a-b_c-d_e-f'));
    // URL の中の ID はサービスの検証（6〜20 文字）に任せる
    assert.deepEqual(parseMediaLink('https://youtu.be/abcdef'), youtube('abcdef'));
});

test('空・https でない・読めない・長すぎる入力は理由を付けて断る', () => {
    const cases = [
        ['', 'empty'],
        ['   \t', 'empty'],
        [null, 'empty'],
        [undefined, 'empty'],
        [123, 'empty'],
        [{ toString: () => ID }, 'empty'],
        ['http://cdn.example.com/a.mp4', 'not_https'],
        ['javascript:alert(1)', 'not_https'],
        ['data:video/mp4;base64,AAAA', 'not_https'],
        ['blob:https://example.com/1234', 'not_https'],
        ['https://user:pass@cdn.example.com/a.mp4', 'invalid'],
        ['https://user@cdn.example.com/a.mp4', 'invalid'],
        ['https://www.youtube.com/watch?v=<script>', 'invalid'],
        ['https://www.youtube.com/watch', 'invalid'],
        ['https://www.youtube.com/channel/UCabcdefghij', 'invalid'],
        ['https://www.youtube.com/@someone/live', 'invalid'],
        ['https://youtu.be/', 'invalid'],
        // プレイリストの埋め込み（videoseries は動画 ID ではない）
        ['https://www.youtube.com/embed/videoseries?list=PLabcdefghijk', 'invalid'],
        ['youtube.com/embed/videoseries?list=PLabcdefghijk', 'invalid'],
        // URL でない短い語を動画 ID にしない（YouTube の ID は 11 文字）
        ['localhost', 'invalid'],
        ['example', 'invalid'],
        ['abcdef', 'invalid'],
        [`${ID}x`, 'invalid'],
        // ポートだけの（ホストに . の無い）ものはスキームとして読む
        ['localhost:8443/a.mp4', 'not_https'],
        [`ftp://youtube.com/watch?v=${ID}`, 'invalid'],
        ['not a url', 'invalid'],
        ['//cdn.example.com/a.mp4', 'invalid'],
        ['abc', 'invalid'],
        [`https://cdn.example.com/${'a'.repeat(MAX_LINK_LENGTH)}.mp4`, 'too_long'],
    ];
    for (const [input, reason] of cases) assert.deepEqual(parseMediaLink(input), problem(reason), String(input));
    for (const reason of ['empty', 'too_long', 'not_https', 'invalid']) assert.ok(linkProblemText(reason));
});

test('上限ちょうどの長さの URL は通す', () => {
    const base = 'https://cdn.example.com/';
    const url = `${base}${'a'.repeat(MAX_LINK_LENGTH - base.length - 4)}.mp4`;
    assert.equal(url.length, MAX_LINK_LENGTH);
    assert.equal(parseMediaLink(url).ok, true);
});

test('共有する URL を読み直すと同じ動画・同じタイムラインの ID になる', () => {
    const inputs = [
        `https://www.youtube.com/watch?v=${ID}&t=10`,
        `https://www.youtube.com/live/${ID}`,
        `youtu.be/${ID}`,
        ID,
        'https://cdn.example.com/a/b.mp4?token=abc#t=3',
        'cdn.example.com/x/index.m3u8',
        'https://例え.jp/動画.mp4',
    ];
    for (const input of inputs) {
        const first = parseMediaLink(input);
        assert.equal(first.ok, true, input);
        const shared = linkToUrl(first.link);
        const again = parseMediaLink(shared);
        assert.deepEqual(again, first, input);
        assert.equal(linkToUrl(again.link), shared);
        assert.equal(linkMediaId(again.link), linkMediaId(first.link));
    }
    assert.equal(linkToUrl({ kind: 'youtube', videoId: ID, live: false }), `https://youtu.be/${ID}`);
    assert.equal(linkToUrl({ kind: 'youtube', videoId: ID, live: true }), `https://www.youtube.com/live/${ID}`);
});

test('YouTube のタイムラインの ID はサービスの /resolve が返す ID と同じ形（映像で読む）', () => {
    assert.equal(linkMediaId({ kind: 'youtube', videoId: ID, live: false }), `youtube:video:video:${ID}`);
    assert.equal(linkMediaId({ kind: 'youtube', videoId: ID, live: true }), `youtube:live:video:${ID}`);
});

test('動画ファイルの ID は長い URL でも Host の上限（512 文字）に収まり、URL ごとに違う', () => {
    const long = parseMediaLink(`https://cdn.example.com/${'x'.repeat(2000)}.mp4`);
    assert.equal(long.ok, true);
    const longId = linkMediaId(long.link);
    assert.ok(longId.startsWith('direct:'));
    assert.ok(longId.length <= 512);
    const urls = [
        ...Array.from({ length: 2000 }, (_, i) => `https://cdn.example.com/v${i}.mp4`),
        // 1 文字違い・並べ替えでも別の ID
        'https://cdn.example.com/ab.mp4',
        'https://cdn.example.com/ba.mp4',
    ];
    const ids = new Set(urls.map((url) => linkMediaId({ kind: 'direct', url, type: 'file' })));
    assert.equal(ids.size, 2002);
    const same = { kind: 'direct', url: 'https://cdn.example.com/a.mp4', type: 'file' };
    assert.equal(linkMediaId(same), linkMediaId({ ...same }));
});

test('/live/ の URL でも /info がライブでないと言えば動画として読み、分からなければ URL の形のまま', () => {
    const live = { kind: 'youtube', videoId: ID, live: true };
    const video = { kind: 'youtube', videoId: ID, live: false };
    // 終わった配信のアーカイブは youtube.com/live/<ID>?si=… で共有される
    const archive = parseMediaLink(`https://www.youtube.com/live/${ID}?si=abc`).link;
    assert.deepEqual(withLiveFromInfo(archive, { id: ID, duration: 5400 }), video);
    assert.deepEqual(withLiveFromInfo(live, { duration: null }), live);
    assert.deepEqual(withLiveFromInfo(video, { duration: 0 }), live);
    assert.deepEqual(withLiveFromInfo(video, { duration: 212 }), video);
    for (const info of [null, {}, { duration: '0' }, 'live']) {
        assert.deepEqual(withLiveFromInfo(live, info), live, JSON.stringify(info));
        assert.deepEqual(withLiveFromInfo(video, info), video, JSON.stringify(info));
    }
    // 変わらないときは同じ値（無駄に作り直さない）
    assert.equal(withLiveFromInfo(live, { duration: null }), live);
    const file = { kind: 'direct', url: 'https://cdn.example.com/a.mp4', type: 'file' };
    assert.equal(withLiveFromInfo(file, { duration: null }), file);
    // 共有する URL も動画の形になる
    assert.equal(linkToUrl(withLiveFromInfo(archive, { duration: 5400 })), `https://youtu.be/${ID}`);
});

test('/info の長さでライブかを決め、形の違う応答は分からないとする', () => {
    assert.equal(liveFromInfo({ id: ID, duration: 212 }), false);
    assert.equal(liveFromInfo({ duration: 0.5 }), false);
    assert.equal(liveFromInfo({ duration: 0 }), true);
    assert.equal(liveFromInfo({ duration: null }), true);
    for (const value of [
        null,
        undefined,
        [],
        'live',
        42,
        {},
        { duration: '212' },
        { duration: Number.POSITIVE_INFINITY },
        { duration: Number.NaN },
        Object.create({ duration: 0 }),
    ]) {
        assert.equal(liveFromInfo(value), null, JSON.stringify(value));
    }
});
