import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const {
    formatTime,
    isMediaPlaying,
    mediaPosition,
    togglePlayback,
    startPlayback,
    autoplaySteps,
    mediaIsLive,
    mediaErrorText,
} = await loadTs('./playback.ts');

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

test('再生を始める（自動再生）: 終わっていれば先頭から、再生中・何も無いなら何もしない', () => {
    const restart = [{ kind: 'seek', time: 0 }, { kind: 'play' }];
    assert.deepEqual(startPlayback(null), []);
    assert.deepEqual(startPlayback(media({ source: null })), []);
    assert.deepEqual(startPlayback(media({ status: 'ready' })), [{ kind: 'play' }]);
    // 同じ URL を入れ直したとき、部屋のタイムラインが終わりにあれば終わりの位置から再生しない
    assert.deepEqual(startPlayback(media({ status: 'ready', timeline: timeline('ended') })), restart);
    assert.deepEqual(startPlayback(media({ status: 'ended' })), restart);
    // 部屋がもう再生中なら、タイムラインに書かない
    assert.deepEqual(startPlayback(media({ status: 'playing' })), []);
    assert.deepEqual(startPlayback(media({ status: 'seeking', timeline: timeline('playing') })), []);
    // 再生ボタンは再生中なら止める。止まっていれば startPlayback と同じ
    for (const patch of [{ status: 'ready' }, { status: 'ended' }, { status: 'paused', timeline: timeline('ended') }]) {
        assert.deepEqual(togglePlayback(media(patch)), startPlayback(media(patch)), JSON.stringify(patch));
    }
});

test('自動再生は、読めて部屋のタイムラインが届いてから決める', () => {
    const shared = (patch) => media({ sync: 'shared', ...patch });
    // 読み込み中・失敗・タイムライン待ち（Host は読み込み直すとタイムラインを取り直す）
    for (const status of ['idle', 'loading', 'error']) {
        assert.equal(autoplaySteps(shared({ status, timeline: timeline('paused') })), null, status);
    }
    assert.equal(autoplaySteps(shared({ status: 'ready', timeline: null })), null);
    // 届いたら startPlayback。終わりにいれば先頭から
    assert.deepEqual(autoplaySteps(shared({ status: 'ready', timeline: timeline('paused') })), [{ kind: 'play' }]);
    assert.deepEqual(autoplaySteps(shared({ status: 'ready', timeline: timeline('ended') })), [
        { kind: 'seek', time: 0 },
        { kind: 'play' },
    ]);
    assert.deepEqual(autoplaySteps(shared({ status: 'paused', timeline: timeline('ended') })), [
        { kind: 'seek', time: 0 },
        { kind: 'play' },
    ]);
    // 部屋がもう再生中なら何もしない（待つのもやめる）
    assert.deepEqual(autoplaySteps(shared({ status: 'playing', timeline: timeline('playing') })), []);
    // 共有しない読み込みはタイムラインを待たない
    assert.deepEqual(autoplaySteps(media({ sync: 'local', status: 'ready', timeline: null })), [{ kind: 'play' }]);
});

test('ライブかは、長さを読めたら <video> に従い、読めるまでは見込みを使う', () => {
    // 読み込む前・読み込み中（長さが無い）
    assert.equal(mediaIsLive(null, true), true);
    assert.equal(mediaIsLive(null, false), false);
    assert.equal(mediaIsLive(media({ status: 'loading', duration: null }), true), true);
    assert.equal(mediaIsLive(media({ status: 'loading', duration: null }), false), false);
    // /live/ の URL でも、長さのある動画（終わった配信のアーカイブ）ならシークできる
    assert.equal(mediaIsLive(media({ status: 'ready', duration: 5400, isLive: false }), true), false);
    // watch?v= でも Host がライブと見たらライブ
    assert.equal(mediaIsLive(media({ status: 'playing', duration: null, isLive: true }), false), true);
    for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(mediaIsLive(media({ duration, isLive: false }), true), true, String(duration));
    }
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
    assert.equal(
        mediaErrorText({ code: 'hls_networkError_manifestLoadError', message: 'manifestLoadError' }),
        fallback,
    );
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
