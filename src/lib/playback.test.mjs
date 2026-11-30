import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { formatTime, isMediaPlaying, mediaPosition, togglePlayback, mediaErrorText } = await loadTs('./playback.ts');

const source = { url: 'https://videoplayer.example/a.mp4', type: 'file', id: 'direct:1' };
const media = (patch = {}) => ({
    targetId: 'link',
    loadId: 'l1',
    source,
    presentation: 'video',
    sync: 'shared',
    status: 'paused',
    currentTime: 0,
    timelineTime: null,
    duration: 100,
    playbackRate: 1,
    volume: 1,
    muted: false,
    isLive: false,
    seekable: [],
    buffered: [],
    error: null,
    timeline: null,
    observedAt: 0,
    ...patch,
});
const timeline = (phase) => ({ phase, revision: 2 });

test('再生中とみなすのは再生・読み込み待ちと、部屋が再生中のシーク', () => {
    assert.equal(isMediaPlaying(null), false);
    assert.equal(isMediaPlaying(media({ status: 'playing' })), true);
    assert.equal(isMediaPlaying(media({ status: 'buffering' })), true);
    assert.equal(isMediaPlaying(media({ status: 'seeking', timeline: timeline('playing') })), true);
    assert.equal(isMediaPlaying(media({ status: 'seeking', timeline: timeline('paused') })), false);
    assert.equal(isMediaPlaying(media({ status: 'seeking' })), false);
    for (const status of ['idle', 'loading', 'ready', 'paused', 'ended', 'error']) {
        assert.equal(isMediaPlaying(media({ status })), false, status);
    }
});

test('再生ボタン: 再生中は止め、止まっていれば再生し、終わっていれば先頭から再生する', () => {
    assert.deepEqual(togglePlayback(null), []);
    assert.deepEqual(togglePlayback(media({ source: null })), []);
    assert.deepEqual(togglePlayback(media({ status: 'playing' })), [{ kind: 'pause' }]);
    assert.deepEqual(togglePlayback(media({ status: 'paused' })), [{ kind: 'play' }]);
    assert.deepEqual(togglePlayback(media({ status: 'ready' })), [{ kind: 'play' }]);
    const restart = [{ kind: 'seek', time: 0 }, { kind: 'play' }];
    assert.deepEqual(togglePlayback(media({ status: 'ended' })), restart);
    // 自分の <video> は止まっているが、部屋のタイムラインは終わっている
    assert.deepEqual(togglePlayback(media({ status: 'paused', timeline: timeline('ended') })), restart);
    // 自動再生を止められた人（部屋は再生中）が押したら再生する
    assert.deepEqual(
        togglePlayback(media({ status: 'error', timeline: timeline('playing'), error: { code: 'play_rejected' } })),
        [{ kind: 'play' }],
    );
});

test('表示の位置は部屋の正規の位置を優先し、壊れた値は 0 にする', () => {
    assert.equal(mediaPosition(null), 0);
    assert.equal(mediaPosition(media({ currentTime: 12, timelineTime: 30 })), 30);
    assert.equal(mediaPosition(media({ currentTime: 12, timelineTime: 0 })), 0);
    assert.equal(mediaPosition(media({ currentTime: 12, timelineTime: null })), 12);
    for (const value of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
        assert.equal(mediaPosition(media({ currentTime: value })), 0, String(value));
        assert.equal(mediaPosition(media({ timelineTime: value })), 0, String(value));
    }
});

test('時間は m:ss で、壊れた値は 0:00', () => {
    assert.equal(formatTime(0), '0:00');
    assert.equal(formatTime(59.9), '0:59');
    assert.equal(formatTime(61), '1:01');
    assert.equal(formatTime(3600), '60:00');
    for (const value of [Number.NaN, -5, Number.POSITIVE_INFINITY]) assert.equal(formatTime(value), '0:00');
});

test('再生の失敗はブラウザの英語の文を出さず、Host の文はそのまま出す', () => {
    assert.equal(mediaErrorText(null), '');
    assert.equal(mediaErrorText(undefined), '');
    const fallback = '動画を読み込めませんでした';
    assert.equal(mediaErrorText({ code: 'network', message: 'MEDIA_ERR_NETWORK', fatal: true }), fallback);
    assert.equal(mediaErrorText({ code: 'hls_networkError_manifestLoadError', message: 'manifestLoadError' }), fallback);
    assert.equal(mediaErrorText({ code: 'dom_7', message: 'weird' }), fallback);
    assert.equal(mediaErrorText({ code: 'unknown', message: 'Unknown media error' }), fallback);
    assert.notEqual(mediaErrorText({ code: 'play_rejected', message: 'play() failed' }), 'play() failed');
    assert.notEqual(mediaErrorText({ code: 'source_not_supported', message: 'Format error' }), 'Format error');
    const host = 'ユーザーが cdn.example.com への外部通信を許可していません';
    assert.equal(mediaErrorText({ code: 'FETCH_DOMAIN_NOT_ALLOWED', message: host }), host);
    // プロトタイプの名前・文字列でない値でも壊れない
    for (const code of ['__proto__', 'constructor', 'toString']) {
        assert.equal(mediaErrorText({ code, message: '' }), fallback, code);
    }
    assert.equal(mediaErrorText({ code: 42, message: 'x' }), fallback);
    assert.equal(mediaErrorText({ code: 'X', message: 42 }), fallback);
});
