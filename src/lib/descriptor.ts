/**
 * 動画サービスの /resolve（YouTube の再生 URL の発行）まわりの純関数。controls とスクリーンが使う。
 */
import type { MediaPresentation, MediaSource } from 'ubichill';

export type YouTubeMode = 'video' | 'live';

/** サービスが返す再生元の ID（backend の stream.py と同じ形）。共有タイムラインの ID にもなる。 */
export function youtubeMediaId(mode: YouTubeMode, presentation: MediaPresentation, videoId: string): string {
    return `youtube:${mode}:${presentation}:${videoId}`;
}

export function resolvePath(videoId: string, mode: YouTubeMode, presentation: MediaPresentation): string {
    return `/resolve/${encodeURIComponent(videoId)}?mode=${mode}&presentation=${presentation}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function parseJson(body: string): unknown {
    try {
        return JSON.parse(body);
    } catch {
        return undefined;
    }
}

/** http(s) の URL のオリジン。ほかのスキーム（javascript: など、オリジンが "null"）は null。 */
function httpOrigin(url: string): string | null {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null;
    } catch {
        return null;
    }
}

/**
 * /resolve の応答を確かめて再生元を取り出す。サービスと同じオリジンで、頼んだ動画の ID のものだけを通す
 * （応答を書き換えられても、別の場所・別の動画を読ませない）。余計なフィールドは捨てる。
 */
export function parsePlaybackDescriptor(
    body: string,
    expected: { apiBase: string; mediaId: string },
): MediaSource | null {
    const value = parseJson(body);
    const source = isRecord(value) ? value.source : undefined;
    if (!isRecord(source)) return null;
    const { url, type, id } = source;
    if (typeof url !== 'string' || (type !== 'hls' && type !== 'file') || id !== expected.mediaId) return null;
    const origin = httpOrigin(url);
    if (origin === null || origin !== httpOrigin(expected.apiBase)) return null;
    return { url, type, id };
}
