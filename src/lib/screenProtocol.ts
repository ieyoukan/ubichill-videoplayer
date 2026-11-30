/**
 * スクリーンが受け取る指示（vp:screen:*）の中身を確かめる純関数。
 *
 * 指示は controls から来るが、Ubi.event は `scope: 'world'` で部屋のどの Worker からでも届く。
 * 型どおりとは限らないので、形を確かめて知っているフィールドだけを取り出す。
 */
import type { MediaPresentation, MediaSource } from 'ubichill';

export interface ScreenLoad {
    source: MediaSource;
    presentation: MediaPresentation;
}

/** Host の共有タイムラインの ID の上限と同じ。 */
const MAX_MEDIA_ID_LENGTH = 512;
const MAX_URL_LENGTH = 8192;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function isHttpsUrl(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return false;
    try {
        return new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

function parseSource(value: unknown): MediaSource | null {
    if (!isRecord(value) || !isHttpsUrl(value.url)) return null;
    const { type, id } = value;
    if (type !== undefined && type !== 'hls' && type !== 'file' && type !== 'auto') return null;
    if (id !== undefined && (typeof id !== 'string' || id.length === 0 || id.length > MAX_MEDIA_ID_LENGTH)) return null;
    return {
        url: value.url,
        ...(type === undefined ? {} : { type }),
        ...(id === undefined ? {} : { id }),
    };
}

export function parseScreenLoad(data: unknown): ScreenLoad | null {
    if (!isRecord(data)) return null;
    const { presentation } = data;
    if (presentation !== 'audio' && presentation !== 'video') return null;
    const source = parseSource(data.source);
    return source ? { source, presentation } : null;
}

/** 音量（0〜1 に収める）。数でなければ null。 */
export function parseVolume(data: unknown): number | null {
    const volume = isRecord(data) ? data.volume : undefined;
    if (typeof volume !== 'number' || !Number.isFinite(volume)) return null;
    return Math.min(1, Math.max(0, volume));
}

/** シーク先（0 以上の秒）。 */
export function parseSeekTime(data: unknown): number | null {
    const time = isRecord(data) ? data.time : undefined;
    return typeof time === 'number' && Number.isFinite(time) && time >= 0 ? time : null;
}

export function parseVisible(data: unknown): boolean | null {
    const visible = isRecord(data) ? data.visible : undefined;
    return typeof visible === 'boolean' ? visible : null;
}
