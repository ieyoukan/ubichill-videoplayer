/**
 * スクリーンのリンク欄に入れた文字列を、再生できるもの（YouTube か動画ファイルの URL）に読み替える純関数群。
 *
 * 部屋で共有するのは正規化した URL（linkToUrl）だけ。全員が同じ文字列を parseMediaLink で読むので、
 * 同じ動画・同じタイムラインの ID（linkMediaId）になる。
 */

export type YouTubeLink = { kind: 'youtube'; videoId: string; live: boolean };
/** type は Host の読み込み方式。拡張子で分からなければ 'auto'（Host が URL から決める）。 */
export type DirectLink = { kind: 'direct'; url: string; type: 'hls' | 'file' | 'auto' };
export type MediaLink = YouTubeLink | DirectLink;

export type LinkProblem = 'empty' | 'too_long' | 'not_https' | 'invalid';
export type LinkParse = { ok: true; link: MediaLink } | { ok: false; problem: LinkProblem };

export const MAX_LINK_LENGTH = 2048;

/** バックエンドの動画 ID の検証（security.py の _VIDEO_ID_PATTERN）と同じ。 */
const VIDEO_ID = /^[\w-]{6,20}$/;
/** URL でなく ID だけを入れたとき。YouTube の ID は 11 文字（`localhost` のような語を ID にしない）。 */
const BARE_VIDEO_ID = /^[\w-]{11}$/;
/** /embed/videoseries?list=… はプレイリストの埋め込みで、動画 ID ではない。 */
const NOT_VIDEO_IDS: ReadonlySet<string> = new Set(['videoseries']);
const YOUTUBE_HOSTS: ReadonlySet<string> = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
]);
const SHORT_HOSTS: ReadonlySet<string> = new Set(['youtu.be', 'www.youtu.be']);
/** パスの 1 つ目がこれなら、2 つ目が動画 ID（/live/ID はライブ）。 */
const ID_PATH_PREFIXES: ReadonlySet<string> = new Set(['live', 'embed', 'shorts', 'v']);
const HLS_PATH = /\.m3u8$/i;
const FILE_PATH = /\.(mp4|m4v|webm|mov|ogv|ogg|mp3|m4a|aac|wav|flac|opus)$/i;
const HAS_SCHEME = /^[a-z][a-z\d+.-]*:/i;
/** スキームを省いた「ホスト.tld/…」「ホスト.tld:ポート/…」。スキームより先に見る（`example.com:8443` をスキームにしない）。 */
const BARE_HOST = /^[^/\s:@]+\.[^/\s:@]+(?::\d+)?(?:[/?#]|$)/;

const problem = (reason: LinkProblem): LinkParse => ({ ok: false, problem: reason });
const youtube = (videoId: string, live: boolean): LinkParse =>
    VIDEO_ID.test(videoId) && !NOT_VIDEO_IDS.has(videoId)
        ? { ok: true, link: { kind: 'youtube', videoId, live } }
        : problem('invalid');

function toUrl(text: string): URL | null {
    if (/\s/.test(text)) return null;
    const candidate = BARE_HOST.test(text) ? `https://${text}` : HAS_SCHEME.test(text) ? text : null;
    if (candidate === null) return null;
    try {
        return new URL(candidate);
    } catch {
        return null;
    }
}

function youtubeFromUrl(url: URL, host: string): LinkParse {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return problem('invalid');
    const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
    if (SHORT_HOSTS.has(host)) return youtube(first, false);
    if (first === 'watch') return youtube(url.searchParams.get('v') ?? '', false);
    if (ID_PATH_PREFIXES.has(first)) return youtube(second, first === 'live');
    return problem('invalid');
}

function directType(pathname: string): DirectLink['type'] {
    if (HLS_PATH.test(pathname)) return 'hls';
    return FILE_PATH.test(pathname) ? 'file' : 'auto';
}

/**
 * 入力（URL・YouTube の動画 ID）を読む。YouTube はホストで見分け、ほかの https の URL は動画ファイルとして直接読む。
 * 文字列の途中に `?v=` があるだけでは YouTube にしない（動画ファイルのキャッシュ避けの `?v=` を取り違えない）。
 */
export function parseMediaLink(input: unknown): LinkParse {
    const text = typeof input === 'string' ? input.trim() : '';
    if (!text) return problem('empty');
    if (text.length > MAX_LINK_LENGTH) return problem('too_long');
    const url = toUrl(text);
    if (!url) return BARE_VIDEO_ID.test(text) ? youtube(text, false) : problem('invalid');
    const host = url.hostname.toLowerCase();
    if (YOUTUBE_HOSTS.has(host) || SHORT_HOSTS.has(host)) return youtubeFromUrl(url, host);
    if (url.protocol !== 'https:') return problem('not_https');
    // 認証情報入りの URL は <video> が読めず、部屋の全員に共有されてしまう
    if (url.username || url.password) return problem('invalid');
    return { ok: true, link: { kind: 'direct', url: url.href, type: directType(url.pathname) } };
}

/** 部屋で共有する正規の URL。parseMediaLink で読み直すと同じ MediaLink に戻る。 */
export function linkToUrl(link: MediaLink): string {
    if (link.kind === 'direct') return link.url;
    return link.live ? `https://www.youtube.com/live/${link.videoId}` : `https://youtu.be/${link.videoId}`;
}

/** 53 bit の文字列ハッシュ（cyrb53）。暗号用ではない。 */
function hash53(text: string): string {
    const mixed = Array.from(text).reduce(
        ([h1, h2], ch) => {
            const code = ch.codePointAt(0) ?? 0;
            return [Math.imul(h1 ^ code, 2654435761), Math.imul(h2 ^ code, 1597334677)];
        },
        [0xdeadbeef, 0x41c6ce57],
    );
    const a = Math.imul(mixed[0] ^ (mixed[0] >>> 16), 2246822507) ^ Math.imul(mixed[1] ^ (mixed[1] >>> 13), 3266489909);
    const b = Math.imul(mixed[1] ^ (mixed[1] >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * 共有タイムラインの ID。YouTube はサービスの /resolve が返す ID と同じ形（スクリーンは映像で読む）。
 * 動画ファイルは URL のハッシュ（Host のタイムラインの ID は 512 文字まで。長い署名付き URL でも収める）。
 */
export function linkMediaId(link: MediaLink): string {
    if (link.kind === 'youtube') return `youtube:${link.live ? 'live' : 'video'}:video:${link.videoId}`;
    return `direct:${hash53(link.url)}`;
}

/**
 * サービスの /info の応答からライブかを決める。長さが正ならライブではない、長さが無い（0・null）ならライブ。
 * 形が違うときは null（分からない）。
 */
export function liveFromInfo(info: unknown): boolean | null {
    if (typeof info !== 'object' || info === null || Array.isArray(info)) return null;
    if (!Object.hasOwn(info, 'duration')) return null;
    const duration = (info as { duration?: unknown }).duration;
    if (duration === null) return true;
    if (typeof duration !== 'number' || !Number.isFinite(duration)) return null;
    return duration <= 0;
}

/**
 * YouTube の URL の形（/live/ か）より /info を優先してライブかを決める。終わった配信のアーカイブは
 * `youtube.com/live/<ID>` の形で共有されるが、ライブとして読むと失敗し、読めてもシークできない。
 * /info が分からなければ URL の形のまま。
 */
export function withLiveFromInfo(link: MediaLink, info: unknown): MediaLink {
    if (link.kind !== 'youtube') return link;
    const live = liveFromInfo(info);
    return live === null || live === link.live ? link : { ...link, live };
}

const PROBLEM_TEXT: Record<LinkProblem, string> = {
    empty: 'URL を入れてください',
    too_long: 'URL が長すぎます',
    not_https: 'https の URL にしてください',
    invalid: '再生できる URL ではありません',
};

export const linkProblemText = (reason: LinkProblem): string => PROBLEM_TEXT[reason];
