/**
 * video-player:screen Worker — 動画を自分の枠に映すスクリーン。
 *
 * 使い方は 2 つ:
 * - 単体: 画面をタップすると操作バーが出る（何もしないと数秒で隠れる）。左端のリンクから URL を入れると、
 *   その動画を部屋のみんなで同じ位置で見る。URL は Ubi.state.sync で共有し（遅れて入った人も読む）、
 *   再生・停止・シークは Ubi.media の共有タイムライン（sync: 'shared'）で揃える。音量は利用者ごと。
 * - セット: controls が参照フィールド `screen` でこのスクリーンを指すと、controls の指示（vp:screen:*）で映し、
 *   状態を参照している controls へ返す。自分の操作バーとリンクは出さない。
 *
 * 2 つは別の <video>（`set` と `link`）に描く。共有タイムラインは <video> ごとなので、単体で入れた URL と
 * controls のトラックがタイムラインを取り合わない（遅れて入った人の読み込みで、部屋の再生が先頭に戻らない）。
 */

import type { ComponentConfig, MediaState } from 'ubichill';
import { VPEvents, VPRoute } from './events';

export const config: ComponentConfig = {
    thumbnail: 'previews/screen.svg',
    mediaTargets: ['set', 'link'],
    watchEntityTypes: ['video-player:screen'],
    watchScope: 'entity',
    defaultTransform: { x: 0, y: 0, z: 2, w: 640, h: 360 },
    capabilities: ['event:emit', 'media:control', 'net:fetch', 'scene:read', 'scene:update', 'ui:render'],
};

import type { JSX } from 'ubichill/jsx-runtime';
import { CheckIcon, LinkIcon, PauseIcon, PlayIcon, ReplayIcon, VolumeIcon } from './icons';
import { linkMediaId, linkProblemText, linkToUrl, liveFromInfo, type MediaLink, parseMediaLink } from './lib/link';
import { nextOverlay, type OverlayEvent } from './lib/overlay';
import {
    formatTime,
    isMediaPlaying,
    mediaErrorText,
    mediaPosition,
    type PlaybackStep,
    togglePlayback,
} from './lib/playback';
import { fetchVideoInfo, resolveYouTube } from './lib/resolve';
import { parseScreenLoad, parseSeekTime, parseVisible, parseVolume } from './lib/screenProtocol';
import { errorMessageOf } from './lib/serviceApi';

/** controls の指示で映す <video>。 */
const SET = 'set';
/** リンクから入れた動画を映す <video>。 */
const LINK = 'link';
const DEFAULT_API_BASE = 'https://videoplayer.youkan.uk';
/** 起動してからこの間 controls から何も来なければ、単体のスクリーンとして動く（セットで操作バーが一瞬出ないように）。 */
const ATTACH_GRACE_MS = 500;
const ACCENT = '#007aff';

type ScreenMode = 'pending' | 'standalone' | 'controlled';

const state = Ubi.state.define({
    // ── 共有 + 永続 ──
    url: Ubi.state.sync('', {
        label: '動画の URL',
        help: 'YouTube か動画ファイル（https）の URL。ライブ配信は youtube.com/live/… の形。操作バーにつないだスクリーンでは使わない',
        placeholder: 'https://youtu.be/...',
    }),
    apiBase: Ubi.state.sync(DEFAULT_API_BASE, { label: 'API ベース URL' }),
    // ── 共有 + 永続 (per-user) ──
    myVolume: Ubi.state.sync(0.7, { perUser: true, editable: false }),
    // ── ローカル ──
    mode: 'pending' as ScreenMode,
    /** リンクの <video> の状態。 */
    media: null as MediaState | null,
    resolving: false,
    loadError: '',
    overlayOpen: false,
    panelOpen: false,
    draft: '',
    draftError: '',
    submitting: false,
});

const apiBase = (): string => state.local.apiBase.trim().replace(/\/+$/, '') || DEFAULT_API_BASE;

function currentLink(): MediaLink | null {
    const parsed = parseMediaLink(state.local.url);
    return parsed.ok ? parsed.link : null;
}

function problemText(): string {
    return state.local.loadError || mediaErrorText(state.local.media?.error);
}

/** 操作バーを出したままにするか（リンク欄を開いている・何も読み込んでいない・失敗を見せている）。 */
function isPinned(): boolean {
    return state.local.panelOpen || currentLink() === null || problemText() !== '';
}

// ── 操作バーを出す・隠す ──────────────────────────
const overlayClock = { shownAt: null as number | null, timer: null as ReturnType<typeof setTimeout> | null };

function overlay(event: OverlayEvent): void {
    if (overlayClock.timer !== null) clearTimeout(overlayClock.timer);
    overlayClock.timer = null;
    if (state.local.mode !== 'standalone') {
        overlayClock.shownAt = null;
        state.local.overlayOpen = false;
        return;
    }
    const step = nextOverlay(overlayClock.shownAt, event, Date.now(), isPinned());
    overlayClock.shownAt = step.shownAt;
    if (step.checkIn !== null) overlayClock.timer = setTimeout(() => overlay('tick'), step.checkIn);
    state.local.overlayOpen = step.shownAt !== null;
}

// ── リンクの動画（単体のとき） ──────────────────────
const linkLoads = { revision: 0 };
/** 自分がリンクから入れた動画の ID。読み込めたら再生を始める（共有タイムラインで部屋の全員が再生する）。 */
const autoplay = { mediaId: null as string | null };

async function loadLink(): Promise<void> {
    if (state.local.mode !== 'standalone') return;
    linkLoads.revision += 1;
    const revision = linkLoads.revision;
    const parsed = parseMediaLink(state.local.url);
    if (!parsed.ok) {
        state.batch(() => {
            state.local.resolving = false;
            state.local.loadError = parsed.problem === 'empty' ? '' : linkProblemText(parsed.problem);
        });
        Ubi.media.setVisible(false, LINK);
        if (state.local.media?.source) Ubi.media.pause(LINK);
        return;
    }
    const link = parsed.link;
    Ubi.media.setVisible(true, LINK);
    state.batch(() => {
        state.local.resolving = link.kind === 'youtube';
        state.local.loadError = '';
    });
    try {
        const source =
            link.kind === 'youtube'
                ? await resolveYouTube(apiBase(), link.videoId, link.live ? 'live' : 'video', 'video')
                : { url: link.url, type: link.type, id: linkMediaId(link) };
        if (revision !== linkLoads.revision || state.local.mode !== 'standalone') return;
        state.local.resolving = false;
        Ubi.media.load({ targetId: LINK, source, presentation: 'video', sync: 'shared' });
    } catch (error) {
        if (revision !== linkLoads.revision) return;
        state.batch(() => {
            state.local.resolving = false;
            state.local.loadError = errorMessageOf(error, '再生 URL を解決できませんでした');
        });
    }
}

/** YouTube の watch・youtu.be の URL でもライブ配信なら、ライブとして読む（/info の長さで見分ける）。 */
async function withLiveDetected(link: MediaLink): Promise<MediaLink> {
    if (link.kind !== 'youtube' || link.live) return link;
    const info = await fetchVideoInfo(apiBase(), link.videoId).catch(() => null);
    return liveFromInfo(info) === true ? { ...link, live: true } : link;
}

// ── 単体か、controls に操作されるか ─────────────────
function enterStandalone(): void {
    if (state.local.mode !== 'pending') return;
    state.local.mode = 'standalone';
    Ubi.media.setVolume(state.local.myVolume, LINK);
    void loadLink();
}

function enterControlled(): void {
    if (state.local.mode === 'controlled') return;
    const wasStandalone = state.local.mode === 'standalone';
    linkLoads.revision += 1;
    autoplay.mediaId = null;
    state.batch(() => {
        state.local.mode = 'controlled';
        state.local.panelOpen = false;
        state.local.media = null;
        state.local.resolving = false;
        state.local.loadError = '';
    });
    overlay('tick');
    if (wasStandalone) {
        // リンクの <video> は使わなくなる。止めて外す（共有タイムラインには書かない）
        Ubi.media.setVisible(false, LINK);
        Ubi.media.destroy(LINK);
    }
}

// ── UI アクション ──────────────────────────────────
function runSteps(steps: readonly PlaybackStep[]): void {
    for (const step of steps) {
        if (step.kind === 'play') Ubi.media.play(LINK);
        else if (step.kind === 'pause') Ubi.media.pause(LINK);
        else Ubi.media.seek(step.time, LINK);
    }
}

const onTapScreen = (): void => {
    if (state.local.panelOpen) {
        state.local.panelOpen = false;
        overlay('interact');
        return;
    }
    overlay('tap');
};
const keepOverlay = (): void => overlay('interact');
const onLinkToggle = (): void => {
    state.batch(() => {
        state.local.panelOpen = !state.local.panelOpen;
        state.local.draft = '';
        state.local.draftError = '';
    });
    overlay('interact');
};
const onDraft = (value: unknown): void => {
    state.batch(() => {
        state.local.draft = String(value ?? '');
        state.local.draftError = '';
    });
    overlay('interact');
};
const onPlayToggle = (): void => {
    runSteps(togglePlayback(state.local.media));
    overlay('interact');
};
const onSeek = (value: unknown): void => {
    const time = parseSeekTime({ time: Number.parseFloat(String(value)) });
    if (time !== null) Ubi.media.seek(time, LINK);
    overlay('interact');
};
const onVolume = (value: unknown): void => {
    const volume = parseVolume({ volume: Number.parseFloat(String(value)) });
    if (volume !== null) state.local.myVolume = volume;
    overlay('interact');
};
const submitLink = async (): Promise<void> => {
    if (state.local.submitting) return;
    const parsed = parseMediaLink(state.local.draft);
    if (!parsed.ok) {
        state.local.draftError = linkProblemText(parsed.problem);
        overlay('interact');
        return;
    }
    state.batch(() => {
        state.local.submitting = true;
        state.local.draftError = '';
    });
    const link = await withLiveDetected(parsed.link);
    if (state.local.mode !== 'standalone') {
        state.local.submitting = false;
        return;
    }
    const url = linkToUrl(link);
    const unchanged = url === state.local.url;
    autoplay.mediaId = linkMediaId(link);
    state.batch(() => {
        state.local.submitting = false;
        state.local.panelOpen = false;
        state.local.draft = '';
        state.local.url = url;
    });
    overlay('interact');
    // 同じ URL は値が変わらず読み直されないので、ここで読み直す（終わった・失敗した動画をもう一度）
    if (unchanged) void loadLink();
};

// ── 副作用のみ。描画は state 読み取りによる自動追跡に任せる ──
state.onChange('url', () => void loadLink());
state.onChange('apiBase', () => {
    if (currentLink()?.kind === 'youtube') void loadLink();
});
state.onChange('myVolume', (volume) => {
    if (state.local.mode === 'standalone') Ubi.media.setVolume(volume, LINK);
});

// ── レンダリング ──────────────────────────────────
const FONT = 'system-ui, -apple-system, sans-serif';

export default function ScreenView(): JSX.Element {
    if (state.local.mode !== 'standalone') {
        // controls の <video> は controls が見せる・畳む。待っている間だけ黒くしておく
        return (
            <div
                style={{
                    position: 'absolute',
                    inset: '0',
                    pointerEvents: 'none',
                    background: state.local.mode === 'pending' ? '#000' : 'transparent',
                }}
            />
        );
    }
    const link = currentLink();
    const showBar = isPinned() || state.local.overlayOpen;
    return (
        <div
            style={{
                position: 'absolute',
                inset: '0',
                overflow: 'hidden',
                background: link ? 'transparent' : '#000',
                fontFamily: FONT,
                userSelect: 'none',
                pointerEvents: 'auto',
                cursor: 'pointer',
            }}
            onUbiClick={onTapScreen}
        >
            {showBar && <ControlBar link={link} />}
        </div>
    );
}

function ControlBar({ link }: { link: MediaLink | null }): JSX.Element {
    const media = state.local.media;
    const loading = state.local.resolving || media?.status === 'loading';
    const ct = mediaPosition(media);
    const duration = media?.duration ?? 0;
    const isLive = media?.isLive || (link?.kind === 'youtube' && link.live);
    const canPlay = link !== null && !!media?.source && !loading;
    const seekDisabled = !canPlay || duration <= 0 || isLive;
    const progress = duration > 0 ? Math.min(100, (ct / duration) * 100) : 0;
    const playing = isMediaPlaying(media);
    const ended = media?.status === 'ended' || media?.timeline?.phase === 'ended';
    const errorText = problemText();
    const timeText =
        link === null || loading
            ? ''
            : `${formatTime(ct)} / ${duration > 0 ? formatTime(duration) : isLive ? 'LIVE' : '--:--'}`;
    const volume = state.local.myVolume;

    return (
        <div
            style={{
                position: 'absolute',
                left: '0',
                right: '0',
                bottom: '0',
                padding: '32px 12px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                background: 'linear-gradient(to top, rgba(0,0,0,0.8), rgba(0,0,0,0.45) 60%, rgba(0,0,0,0))',
                cursor: 'default',
            }}
            onUbiClick={keepOverlay}
        >
            {state.local.panelOpen && <LinkPanel />}
            <input
                type="range"
                aria-label="再生位置"
                min="0"
                max={String(duration > 0 ? duration : 100)}
                step="0.1"
                value={String(seekDisabled ? 0 : ct.toFixed(1))}
                disabled={seekDisabled}
                style={{
                    width: '100%',
                    height: '4px',
                    margin: '0',
                    display: 'block',
                    cursor: seekDisabled ? 'default' : 'pointer',
                    accentColor: ACCENT,
                    appearance: 'none',
                    background: `linear-gradient(to right, ${ACCENT} ${progress}%, rgba(255,255,255,0.25) ${progress}%)`,
                    borderRadius: '2px',
                    outline: 'none',
                    opacity: seekDisabled ? '0.5' : '1',
                }}
                onUbiInput={keepOverlay}
                onUbiChange={onSeek}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0' }}>
                <IconButton
                    label="URL を入れる"
                    active={state.local.panelOpen || link === null}
                    expanded={state.local.panelOpen}
                    onClick={onLinkToggle}
                >
                    <LinkIcon size={20} />
                </IconButton>
                <IconButton
                    label={playing ? '一時停止' : ended ? '最初から再生' : '再生'}
                    disabled={!canPlay}
                    onClick={onPlayToggle}
                >
                    {playing ? <PauseIcon size={22} /> : ended ? <ReplayIcon size={20} /> : <PlayIcon size={22} />}
                </IconButton>
                <span
                    role={errorText ? 'alert' : undefined}
                    style={{
                        flex: '1',
                        minWidth: '0',
                        fontSize: '12px',
                        fontVariantNumeric: 'tabular-nums',
                        color: errorText ? '#ff8a80' : 'rgba(255,255,255,0.85)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                    }}
                >
                    {errorText || timeText}
                </span>
                <span style={{ color: 'rgba(255,255,255,0.85)', display: 'flex', alignItems: 'center' }}>
                    <VolumeIcon volume={volume} size={18} />
                </span>
                <input
                    type="range"
                    aria-label="音量"
                    min="0"
                    max="1"
                    step="0.01"
                    value={String(volume)}
                    style={{
                        width: '72px',
                        height: '3px',
                        flexShrink: '0',
                        cursor: 'pointer',
                        accentColor: ACCENT,
                        appearance: 'none',
                        background: `linear-gradient(to right, #fff ${volume * 100}%, rgba(255,255,255,0.25) ${volume * 100}%)`,
                        borderRadius: '2px',
                        outline: 'none',
                    }}
                    onUbiInput={onVolume}
                />
            </div>
        </div>
    );
}

function LinkPanel(): JSX.Element {
    const { draft, draftError, submitting } = state.local;
    const canSubmit = !submitting && draft.trim() !== '';
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxWidth: '560px' }}>
            <form
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px',
                    borderRadius: '10px',
                    background: 'rgba(28,28,30,0.94)',
                    border: '1px solid rgba(255,255,255,0.12)',
                }}
                onUbiSubmit={() => {
                    void submitLink();
                }}
            >
                <input
                    type="text"
                    aria-label="動画の URL"
                    placeholder="YouTube・動画の URL"
                    value={draft}
                    style={{
                        flex: '1',
                        minWidth: '0',
                        padding: '8px 10px',
                        borderRadius: '7px',
                        border: '1px solid rgba(255,255,255,0.16)',
                        background: 'rgba(255,255,255,0.08)',
                        color: '#fff',
                        fontSize: '13px',
                        fontFamily: FONT,
                        outline: 'none',
                        userSelect: 'text',
                    }}
                    onUbiInput={onDraft}
                />
                <button
                    type="submit"
                    aria-label="読み込む"
                    disabled={!canSubmit}
                    style={{
                        width: '34px',
                        height: '34px',
                        flexShrink: '0',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: 'none',
                        borderRadius: '7px',
                        background: ACCENT,
                        color: '#fff',
                        cursor: canSubmit ? 'pointer' : 'default',
                        opacity: canSubmit ? '1' : '0.4',
                    }}
                >
                    <CheckIcon size={18} />
                </button>
            </form>
            {draftError && (
                <div role="alert" style={{ fontSize: '12px', color: '#ff8a80', paddingLeft: '4px' }}>
                    {draftError}
                </div>
            )}
        </div>
    );
}

function IconButton({
    children,
    label,
    onClick,
    disabled = false,
    active = false,
    expanded,
}: {
    children: JSX.Element;
    label: string;
    onClick: () => void;
    disabled?: boolean;
    active?: boolean;
    expanded?: boolean;
}): JSX.Element {
    return (
        <button
            type="button"
            aria-label={label}
            aria-expanded={expanded === undefined ? undefined : String(expanded)}
            disabled={disabled}
            style={{
                width: '34px',
                height: '34px',
                flexShrink: '0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0',
                border: 'none',
                borderRadius: '8px',
                background: active ? 'rgba(0,122,255,0.22)' : 'transparent',
                color: disabled ? 'rgba(255,255,255,0.35)' : active ? '#5aa9ff' : '#fff',
                cursor: disabled ? 'default' : 'pointer',
            }}
            onUbiClick={onClick}
        >
            {children}
        </button>
    );
}

// ── controls からの指示（controls 用の <video> に流す） ──
VPEvents.on('vp:screen:attach', () => enterControlled());
VPEvents.on('vp:screen:load', (data) => {
    const command = parseScreenLoad(data);
    if (!command) {
        Ubi.log('[screen] 読み込みの指示の形が違うので無視しました', 'warn');
        return;
    }
    enterControlled();
    Ubi.media.setVisible(command.presentation === 'video', SET);
    Ubi.media.load({ targetId: SET, source: command.source, presentation: command.presentation, sync: 'shared' });
});
VPEvents.on('vp:screen:play', () => {
    enterControlled();
    Ubi.media.play(SET);
});
VPEvents.on('vp:screen:pause', () => {
    enterControlled();
    Ubi.media.pause(SET);
});
VPEvents.on('vp:screen:seek', (data) => {
    const time = parseSeekTime(data);
    if (time === null) return;
    enterControlled();
    Ubi.media.seek(time, SET);
});
VPEvents.on('vp:screen:volume', (data) => {
    const volume = parseVolume(data);
    if (volume === null) return;
    enterControlled();
    Ubi.media.setVolume(volume, SET);
});
VPEvents.on('vp:screen:visible', (data) => {
    const visible = parseVisible(data);
    if (visible === null) return;
    enterControlled();
    Ubi.media.setVisible(visible, SET);
});

// ── <video> の状態 ───────────────────────────────
VPEvents.on('media:stateChange', (mediaState) => {
    if (mediaState.targetId === SET) {
        VPEvents.emit('vp:screen:state', mediaState, VPRoute.referrers);
        return;
    }
    if (mediaState.targetId !== LINK || state.local.mode !== 'standalone') return;
    state.local.media = mediaState;
    if (autoplay.mediaId !== null && mediaState.status === 'ready' && mediaState.source?.id === autoplay.mediaId) {
        autoplay.mediaId = null;
        Ubi.media.play(LINK);
    }
});

// controls より後に起動したときのために、参照している controls に知らせる（attach と今のトラックが届き直す）
VPEvents.emit('vp:screen:ready', {}, VPRoute.referrers);
setTimeout(enterStandalone, ATTACH_GRACE_MS);
