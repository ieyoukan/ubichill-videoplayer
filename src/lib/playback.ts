/**
 * 再生まわりの純粋ロジック（コンポーネントから独立した「システム」）。
 * controls / playlist / screen など複数 worker から使う。状態は引数で受け取り、副作用は持たない。
 */
import type { MediaError, MediaState } from 'ubichill';

/** 共有時計の状態。controls の state.local がそのまま満たす形。 */
export interface PlaybackClock {
    isPlaying: boolean;
    baselineTime: number;
    playEpoch: number;
    duration: number;
}

/**
 * 共有時計から現在の再生位置 (秒) を算出する純関数。
 * 全クライアントが同じ baselineTime / playEpoch / isPlaying から計算するため、
 * Date.now() のクロックスキューが無視できる範囲なら位置は揃う。
 */
export function computeCurrentTime(c: PlaybackClock, now: number = Date.now()): number {
    if (!c.isPlaying) return c.baselineTime;
    const advanced = c.baselineTime + (now - c.playEpoch) / 1000;
    return c.duration > 0 ? Math.min(advanced, c.duration) : advanced;
}

/**
 * 共有時計が不正かどうか（新規作成インスタンスで playEpoch が stale=0 のまま
 * isPlaying=true 等）。生の経過位置が duration を超えていたら不正とみなす。
 */
export function isClockOverrun(c: PlaybackClock, now: number = Date.now()): boolean {
    if (!c.isPlaying || c.duration <= 0) return false;
    const raw = c.baselineTime + (now - c.playEpoch) / 1000;
    return raw > c.duration;
}

/** 秒を m:ss 表記にする。0 以下/非有限は '0:00'。 */
export function formatTime(sec: number): string {
    if (!Number.isFinite(sec) || sec <= 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

/** 再生中とみなすか（読み込み待ち・部屋の再生中のシークも含む）。 */
export function isMediaPlaying(media: MediaState | null): boolean {
    if (!media) return false;
    if (media.status === 'playing' || media.status === 'buffering') return true;
    return media.status === 'seeking' && media.timeline?.phase === 'playing';
}

/** 表示する再生位置（部屋の正規の位置を優先）。 */
export function mediaPosition(media: MediaState | null): number {
    const time = media?.timelineTime ?? media?.currentTime ?? 0;
    return Number.isFinite(time) && time > 0 ? time : 0;
}

export type PlaybackStep = { kind: 'play' } | { kind: 'pause' } | { kind: 'seek'; time: number };

/**
 * 再生を始める手順。終わった動画はそのまま再生しても終わりの位置から動かないので、先頭へ戻してから再生する。
 * 何も読み込んでいない・もう再生中なら何もしない（部屋のタイムラインに要らない書き込みをしない）。
 */
export function startPlayback(media: MediaState | null): PlaybackStep[] {
    if (!media?.source || isMediaPlaying(media)) return [];
    if (media.status === 'ended' || media.timeline?.phase === 'ended') {
        return [{ kind: 'seek', time: 0 }, { kind: 'play' }];
    }
    return [{ kind: 'play' }];
}

/**
 * 読み込んだ動画を自動で再生し始める手順（startPlayback）。読み込み中・失敗と、共有のタイムラインがまだ届いていない間は
 * 決めない（null）。タイムラインより先に読めたときに、部屋が終わりの位置にいるのを知らずに再生しないため。
 */
export function autoplaySteps(media: MediaState): PlaybackStep[] | null {
    if (media.status === 'idle' || media.status === 'loading' || media.status === 'error') return null;
    if (media.sync === 'shared' && !media.timeline) return null;
    return startPlayback(media);
}

/** 再生ボタンを押したときの手順。再生中なら止め、そうでなければ startPlayback。 */
export function togglePlayback(media: MediaState | null): PlaybackStep[] {
    if (media?.source && isMediaPlaying(media)) return [{ kind: 'pause' }];
    return startPlayback(media);
}

/**
 * ライブか。<video> が長さを読めたら（Host の isLive・duration）それに従い、読めるまでは見込み（URL の形・トラックの種類）を使う。
 */
export function mediaIsLive(media: MediaState | null, expected: boolean): boolean {
    if (media?.isLive) return true;
    const duration = media?.duration;
    return typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? false : expected;
}

const MEDIA_ERROR_TEXT: ReadonlyMap<string, string> = new Map([
    ['play_rejected', '再生を押すと再生します'],
    ['source_not_supported', 'この動画は再生できません'],
    ['network', '動画を読み込めませんでした'],
    ['decode', '動画を読み込めませんでした'],
]);
const FALLBACK_ERROR_TEXT = '動画を読み込めませんでした';

/** 再生の失敗を利用者向けの文にする。ブラウザ・hls.js の英語の文は出さない。Host の文（日本語）はそのまま出す。 */
export function mediaErrorText(error: MediaError | null | undefined): string {
    if (!error) return '';
    const code = typeof error.code === 'string' ? error.code : '';
    const known = MEDIA_ERROR_TEXT.get(code);
    if (known) return known;
    if (!code || code.startsWith('hls_') || code.startsWith('dom_') || code === 'unknown') return FALLBACK_ERROR_TEXT;
    return typeof error.message === 'string' && error.message ? error.message : FALLBACK_ERROR_TEXT;
}
