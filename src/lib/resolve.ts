/** YouTube の動画をサービスの /resolve で再生元にする（controls とスクリーンが使う）。 */
import type { MediaPresentation, MediaSource } from 'ubichill';
import { parsePlaybackDescriptor, resolvePath, type YouTubeMode, youtubeMediaId } from './descriptor';
import { serviceFetch } from './serviceApi';

/** 失敗は例外（ServiceApiError なら利用者向けの文を持つ。errorMessageOf で取り出す）。 */
export async function resolveYouTube(
    apiBase: string,
    videoId: string,
    mode: YouTubeMode,
    presentation: MediaPresentation,
): Promise<MediaSource> {
    const response = await serviceFetch(apiBase, resolvePath(videoId, mode, presentation));
    if (!response.ok) throw new Error('resolve request failed');
    const source = parsePlaybackDescriptor(response.body, {
        apiBase,
        mediaId: youtubeMediaId(mode, presentation, videoId),
    });
    if (!source) throw new Error('invalid playback descriptor');
    return source;
}

/** サービスの /info の応答（ライブかの判定は liveFromInfo）。読めなければ null。 */
export async function fetchVideoInfo(apiBase: string, videoId: string): Promise<unknown> {
    const response = await serviceFetch(apiBase, `/info/${encodeURIComponent(videoId)}`);
    if (!response.ok) return null;
    try {
        return JSON.parse(response.body) as unknown;
    } catch {
        return null;
    }
}
