import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { parseScreenLoad, parseVolume, parseSeekTime, parseVisible } = await loadTs('./screenProtocol.ts');

const url = 'https://videoplayer.example/stream/file/video/x?exp=1&sig=a';

test('読み込みの指示は https の再生元だけを、知っているフィールドだけにして通す', () => {
    assert.deepEqual(
        parseScreenLoad({ presentation: 'audio', source: { url, type: 'file', id: 'youtube:video:audio:x', extra: 1 }, x: 2 }),
        { presentation: 'audio', source: { url, type: 'file', id: 'youtube:video:audio:x' } },
    );
    assert.deepEqual(parseScreenLoad({ presentation: 'video', source: { url } }), {
        presentation: 'video',
        source: { url },
    });
    assert.deepEqual(parseScreenLoad({ presentation: 'video', source: { url, type: 'auto', id: 'a'.repeat(512) } }), {
        presentation: 'video',
        source: { url, type: 'auto', id: 'a'.repeat(512) },
    });
});

test('形の違う・危ない読み込みの指示は通さない', () => {
    const rejected = [
        null,
        undefined,
        'load',
        [],
        {},
        { presentation: 'video' },
        { source: { url } },
        { presentation: 'picture', source: { url } },
        { presentation: 'video', source: null },
        { presentation: 'video', source: [url] },
        { presentation: 'video', source: { url: 'http://videoplayer.example/a.mp4' } },
        { presentation: 'video', source: { url: 'javascript:alert(1)' } },
        { presentation: 'video', source: { url: 'data:video/mp4;base64,AAAA' } },
        { presentation: 'video', source: { url: '/relative.mp4' } },
        { presentation: 'video', source: { url: 42 } },
        { presentation: 'video', source: { url: `https://a.example/${'x'.repeat(9000)}` } },
        { presentation: 'video', source: { url, type: 'video' } },
        { presentation: 'video', source: { url, type: 'HLS' } },
        { presentation: 'video', source: { url, id: '' } },
        { presentation: 'video', source: { url, id: 'a'.repeat(513) } },
        { presentation: 'video', source: { url, id: 7 } },
    ];
    for (const data of rejected) assert.equal(parseScreenLoad(data), null, JSON.stringify(data)?.slice(0, 120));
});

test('音量は 0〜1 に収め、数でなければ無視する', () => {
    assert.equal(parseVolume({ volume: 0.25 }), 0.25);
    assert.equal(parseVolume({ volume: 0 }), 0);
    assert.equal(parseVolume({ volume: -3 }), 0);
    assert.equal(parseVolume({ volume: 7 }), 1);
    assert.equal(parseVolume({ volume: -0 }), 0);
    for (const data of [
        null,
        {},
        { volume: '0.5' },
        { volume: Number.NaN },
        { volume: Number.POSITIVE_INFINITY },
        { volume: null },
        [0.5],
    ]) {
        assert.equal(parseVolume(data), null, JSON.stringify(data));
    }
});

test('シーク先は 0 以上の有限の秒だけ', () => {
    assert.equal(parseSeekTime({ time: 0 }), 0);
    assert.equal(parseSeekTime({ time: 12.5 }), 12.5);
    for (const data of [null, {}, { time: -0.1 }, { time: '3' }, { time: Number.NaN }, { time: Number.POSITIVE_INFINITY }]) {
        assert.equal(parseSeekTime(data), null, JSON.stringify(data));
    }
});

test('見せるかは真偽値だけ', () => {
    assert.equal(parseVisible({ visible: true }), true);
    assert.equal(parseVisible({ visible: false }), false);
    for (const data of [null, {}, { visible: 'false' }, { visible: 0 }, { visible: null }]) {
        assert.equal(parseVisible(data), null, JSON.stringify(data));
    }
});
