/**
 * video-player:controls Worker — 再生制御の中枢。
 *
 * 再生位置と再生状態は Host の MediaState / Server timeline を正本とする。
 * controls 自身は時計を進めず、UI intent をスクリーンへ送るだけ。
 *
 * 動画は参照フィールド `screen` が指すスクリーン（video-player:screen）が自分の枠に描く。
 * controls は再生の指示（vp:screen:*）を送り、スクリーンが返す状態（vp:screen:state）で UI を描く。
 * トラックは参照フィールド `playlist` が指すプレイリストに問い合わせる。
 */

import type { ComponentConfig, MediaPresentation, MediaSource, MediaState } from 'ubichill';
import { VPEvents, VPRoute } from './events';

export const config: ComponentConfig = {
    thumbnail: 'previews/controls.svg',
    watchEntityTypes: ['video-player:controls'],
    watchScope: 'entity',
    defaultTransform: { x: 0, y: 370, z: 198, w: 640, h: 60 },
    capabilities: ['event:emit', 'net:fetch', 'scene:read', 'scene:update', 'ui:render'],
    dataFields: {
        screen: {
            type: 'entityRef',
            component: 'video-player:screen',
            required: true,
            label: 'スクリーン',
            help: '動画を映すスクリーン（video-player:screen を持つ Entity）',
        },
        playlist: {
            type: 'entityRef',
            component: 'video-player:playlist',
            required: true,
            label: 'プレイリスト',
            help: '再生するトラックの一覧（video-player:playlist を持つ Entity）',
        },
    },
};

import {
    AudioOnlyIcon,
    PauseIcon,
    PlayIcon,
    RepeatIcon,
    RepeatOneIcon,
    ShuffleIcon,
    SkipNextIcon,
    SkipPrevIcon,
    VideoIcon,
    VolumeIcon,
} from './icons';
import { canReuseSource, youtubeMediaId } from './lib/descriptor';
import { formatTime, isMediaPlaying, mediaErrorText, mediaIsLive, mediaPosition, togglePlayback } from './lib/playback';
import { resolveYouTube } from './lib/resolve';
import { errorMessageOf } from './lib/serviceApi';
import { extractVideoId, thumbnailUrl } from './lib/youtube';
import type { LoopMode, Track } from './types';

const DEFAULT_API_BASE = 'https://videoplayer.youkan.uk';
/** 読み込みを送ってからこの間スクリーンから何も返らなければ、つながっていないと知らせる。 */
const SCREEN_REPLY_MS = 10_000;
const NOT_CONNECTED_TEXT = 'スクリーンにつながっていません';

const state = Ubi.state.define({
    // ── 共有 + 永続。runtime 専用は editable:false で Inspector から除外 ──
    autoplay: Ubi.state.sync(false, {
        label: '作成時に自動再生',
        help: 'オンにすると、インスタンス作成時にプレイリスト先頭から再生を開始します',
    }),
    loop: Ubi.state.sync<LoopMode>('none', {
        label: 'ループ',
        options: ['none', 'one', 'all'],
    }),
    shuffle: Ubi.state.sync(false, { label: 'シャッフル' }),
    audioOnly: Ubi.state.sync(false, { label: 'スクリーンを畳む' }),
    apiBase: Ubi.state.sync(DEFAULT_API_BASE, { label: 'API ベース URL' }),
    // ── 共有 + 永続 (per-user) ──
    myVolume: Ubi.state.sync(0.7, { perUser: true, editable: false }),
    // ── ローカル ──
    currentTrack: null as Track | null,
    currentIndex: 0,
    totalTracks: 0,
    isLoading: false,
    errorMessage: '',
    /** 読み込みを送ったのにスクリーンが返事をしない（参照 `screen` が未設定・違う相手を指している）。 */
    screenMissing: false,
    mediaState: null as MediaState | null,
});

// ── ヘルパー ────────────────────────────────────────
function apiBase(): string {
    return state.local.apiBase.trim().replace(/\/$/, '') || DEFAULT_API_BASE;
}

function presentation(): MediaPresentation {
    return state.local.audioOnly ? 'audio' : 'video';
}

function mediaIdFor(track: Track): string {
    return youtubeMediaId(track.mode, presentation(), extractVideoId(track.id));
}

// ── スクリーンの返事 ────────────────────────────────
const screenReply = { timer: null as ReturnType<typeof setTimeout> | null };

function expectScreenReply(): void {
    if (screenReply.timer !== null) clearTimeout(screenReply.timer);
    screenReply.timer = setTimeout(() => {
        screenReply.timer = null;
        state.local.screenMissing = true;
    }, SCREEN_REPLY_MS);
}

function heardFromScreen(): void {
    if (screenReply.timer !== null) clearTimeout(screenReply.timer);
    screenReply.timer = null;
    if (state.local.screenMissing) state.local.screenMissing = false;
}

// ── トラックの読み込み ──────────────────────────────
type ScreenLoad = { source: MediaSource; presentation: MediaPresentation };
/**
 * inFlight は解決中のトラックの ID。sent は最後にスクリーンへ送った読み込み（スクリーンが後から操作を受け付けたとき、
 * /resolve をやり直さずに送り直す。/resolve は接続元 IP ごとに回数の制限がある）。
 */
const loads = {
    revision: 0,
    inFlight: null as string | null,
    sent: null as { mediaId: string; command: ScreenLoad; resolvedAt: number } | null,
};

function sendLoad(command: ScreenLoad): void {
    VPEvents.emit('vp:screen:load', command, VPRoute.screen);
    expectScreenReply();
}

async function loadCurrentTrack(): Promise<void> {
    const track = state.local.currentTrack;
    if (!track) return;
    loads.revision += 1;
    const revision = loads.revision;
    const mediaId = mediaIdFor(track);
    loads.inFlight = mediaId;
    state.batch(() => {
        state.local.isLoading = true;
        state.local.errorMessage = '';
    });
    try {
        const kind = presentation();
        const source = await resolveYouTube(apiBase(), extractVideoId(track.id), track.mode, kind);
        if (revision !== loads.revision || state.local.currentTrack?.id !== track.id) return;
        loads.inFlight = null;
        loads.sent = { mediaId, command: { source, presentation: kind }, resolvedAt: Date.now() };
        sendLoad(loads.sent.command);
    } catch (error) {
        if (revision !== loads.revision || state.local.currentTrack?.id !== track.id) return;
        loads.inFlight = null;
        state.batch(() => {
            state.local.isLoading = false;
            state.local.errorMessage = errorMessageOf(error, '再生URLを解決できませんでした');
        });
    }
}

/** 今のトラックをスクリーンへ送り直す。解決中なら終わったときに送られる。受け取ってすぐの再生元は使い回す。 */
function resendCurrentTrack(): void {
    const track = state.local.currentTrack;
    if (!track) return;
    const mediaId = mediaIdFor(track);
    if (loads.inFlight === mediaId) return;
    const sent = loads.sent;
    if (sent?.mediaId === mediaId && canReuseSource(sent.command.source, sent.resolvedAt, Date.now())) {
        sendLoad(sent.command);
        return;
    }
    void loadCurrentTrack();
}

// ── スクリーンへの指示 ───────────────────────────────
const screen = {
    play: (): void => VPEvents.emit('vp:screen:play', {}, VPRoute.screen),
    pause: (): void => VPEvents.emit('vp:screen:pause', {}, VPRoute.screen),
    seek: (time: number): void => VPEvents.emit('vp:screen:seek', { time }, VPRoute.screen),
    volume: (volume: number): void => VPEvents.emit('vp:screen:volume', { volume }, VPRoute.screen),
    visible: (visible: boolean): void => VPEvents.emit('vp:screen:visible', { visible }, VPRoute.screen),
};

/** 利用者の音量と畳むかを渡す（起動時と、スクリーンが後から操作を受け付けたとき）。 */
function sendPreferences(): void {
    screen.volume(state.local.myVolume);
    screen.visible(!state.local.audioOnly);
}

// ── UI アクション ──────────────────────────────────
const onSeek = (time: number): void => {
    if (Number.isFinite(time)) screen.seek(time);
};
const onPlayToggle = (): void => {
    for (const step of togglePlayback(state.local.mediaState)) {
        if (step.kind === 'play') screen.play();
        else if (step.kind === 'pause') screen.pause();
        else screen.seek(step.time);
    }
};
const onPrev = (): void => {
    VPEvents.emit('vp:track:prev', {}, VPRoute.playlist);
};
const onNext = (): void => {
    VPEvents.emit('vp:track:next', { loop: state.local.loop, shuffle: state.local.shuffle }, VPRoute.playlist);
};
const onShuffleToggle = (): void => {
    state.local.shuffle = !state.local.shuffle;
};
const onLoopCycle = (): void => {
    state.local.loop = state.local.loop === 'none' ? 'all' : state.local.loop === 'all' ? 'one' : 'none';
};
const onVolumeChange = (v: number): void => {
    state.local.myVolume = v;
};
const onAudioOnlyToggle = (): void => {
    state.local.audioOnly = !state.local.audioOnly;
};

// ── 副作用のみ。描画は state 読み取りによる自動追跡に任せる ──
state.onChange('audioOnly', (audioOnly) => {
    screen.visible(!audioOnly);
    void loadCurrentTrack();
});
state.onChange('myVolume', (v) => screen.volume(v));

// ── レンダリング（自動追跡: MediaState 通知で再描画） ─────
export default function ControlsView() {
    const track = state.local.currentTrack;
    const media = state.local.mediaState;
    const thumb = track ? thumbnailUrl(track.id) : '';
    const ct = mediaPosition(media);
    const duration = media?.duration ?? 0;
    const progress = duration > 0 ? (ct / duration) * 100 : 0;
    const isLive = mediaIsLive(media, track?.mode === 'live');
    const screenMissing = state.local.screenMissing;
    const isLoading = !screenMissing && (state.local.isLoading || media?.status === 'loading');
    const errorMessage =
        mediaErrorText(media?.error) || state.local.errorMessage || (screenMissing ? NOT_CONNECTED_TEXT : '');
    const volume = state.local.myVolume;
    const LoopIconComp = state.local.loop === 'one' ? RepeatOneIcon : RepeatIcon;
    const isPlaying = isMediaPlaying(media);
    const empty = state.local.totalTracks === 0;
    const seekBackground = isLoading
        ? 'linear-gradient(90deg, rgba(255,255,255,0.05) 0%, rgba(0,122,255,0.5) 50%, rgba(255,255,255,0.05) 100%)'
        : `linear-gradient(to right, #007aff ${progress}%, rgba(255,255,255,0.2) ${progress}%)`;
    const seekDisabled = isLoading || duration <= 0 || isLive;

    return (
        <div
            style={{
                position: 'absolute',
                inset: '0',
                background: '#1a1a1a',
                borderRadius: '12px',
                padding: '8px 12px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
                border: '1px solid rgba(255,255,255,0.08)',
                fontFamily: 'system-ui, -apple-system, sans-serif',
                userSelect: 'none',
                pointerEvents: 'auto',
            }}
        >
            <input
                type="range"
                min="0"
                max={String(duration > 0 ? duration : 100)}
                step="0.1"
                value={String(isLoading ? 0 : ct.toFixed(1))}
                disabled={seekDisabled}
                style={{
                    width: '100%',
                    height: '4px',
                    marginBottom: '8px',
                    display: 'block',
                    cursor: seekDisabled ? 'default' : 'pointer',
                    accentColor: '#007aff',
                    appearance: 'none',
                    background: seekBackground,
                    backgroundSize: isLoading ? '200% 100%' : '100% 100%',
                    animation: isLoading ? 'ubichill-vp-loading 1.5s linear infinite' : 'none',
                    borderRadius: '2px',
                    outline: 'none',
                }}
                onUbiInput={(val: unknown) => onSeek(Number.parseFloat(String(val)))}
            />
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                }}
            >
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flex: '1',
                        minWidth: '0',
                    }}
                >
                    {thumb && (
                        <img
                            src={thumb}
                            alt=""
                            decoding="async"
                            width="36"
                            height="36"
                            style={{
                                width: '36px',
                                height: '36px',
                                borderRadius: '4px',
                                objectFit: 'cover',
                                flexShrink: '0',
                            }}
                        />
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: '0' }}>
                        <div
                            style={{
                                fontSize: '12px',
                                fontWeight: '600',
                                color: errorMessage ? '#ff6b6b' : '#fff',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}
                        >
                            {errorMessage || (track ? track.title || track.id : '---')}
                        </div>
                        <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.6)' }}>
                            {formatTime(ct)} / {duration > 0 ? formatTime(duration) : isLive ? 'LIVE' : '--:--'}
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <CtrlBtn disabled={empty} onClick={onPrev}>
                        <SkipPrevIcon size={18} />
                    </CtrlBtn>
                    <button
                        type="button"
                        disabled={empty}
                        style={{
                            background: '#007aff',
                            border: 'none',
                            color: '#fff',
                            cursor: empty ? 'not-allowed' : 'pointer',
                            width: '36px',
                            height: '36px',
                            borderRadius: '50%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            boxShadow: '0 2px 8px rgba(0,122,255,0.3)',
                            opacity: empty ? '0.5' : '1',
                        }}
                        onUbiClick={onPlayToggle}
                    >
                        {isPlaying ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
                    </button>
                    <CtrlBtn disabled={empty} onClick={onNext}>
                        <SkipNextIcon size={18} />
                    </CtrlBtn>
                </div>

                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flex: '1',
                        justifyContent: 'flex-end',
                    }}
                >
                    <CtrlBtn active={state.local.shuffle} onClick={onShuffleToggle}>
                        <ShuffleIcon size={16} />
                    </CtrlBtn>
                    <CtrlBtn active={state.local.loop !== 'none'} onClick={onLoopCycle}>
                        <LoopIconComp size={16} />
                    </CtrlBtn>
                    <CtrlBtn
                        active={state.local.audioOnly}
                        title={state.local.audioOnly ? 'スクリーンを展開' : 'スクリーンを畳んで音声のみ再生'}
                        onClick={onAudioOnlyToggle}
                    >
                        {state.local.audioOnly ? <VideoIcon size={16} /> : <AudioOnlyIcon size={16} />}
                    </CtrlBtn>
                    <span
                        style={{
                            color: 'rgba(255,255,255,0.8)',
                            display: 'flex',
                            alignItems: 'center',
                        }}
                    >
                        <VolumeIcon volume={volume} size={16} />
                    </span>
                    <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        value={String(volume)}
                        style={{
                            width: '60px',
                            height: '3px',
                            background: 'rgba(255,255,255,0.2)',
                            borderRadius: '2px',
                            outline: 'none',
                            cursor: 'pointer',
                            appearance: 'none',
                            accentColor: '#007aff',
                        }}
                        onUbiInput={(val: unknown) => onVolumeChange(Number.parseFloat(String(val)))}
                    />
                </div>
            </div>
        </div>
    );
}

function CtrlBtn({
    children,
    onClick,
    disabled = false,
    active = false,
    title,
}: {
    children: import('ubichill/jsx-runtime').JSX.Element | import('ubichill/jsx-runtime').JSX.Element[] | null;
    onClick: () => void;
    disabled?: boolean;
    active?: boolean;
    title?: string;
}): import('ubichill/jsx-runtime').JSX.Element {
    return (
        <button
            type="button"
            disabled={disabled}
            title={title}
            style={{
                background: 'transparent',
                border: 'none',
                cursor: disabled ? 'not-allowed' : 'pointer',
                padding: '6px',
                borderRadius: '6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: '0',
                color: disabled ? 'rgba(255,255,255,0.3)' : active ? '#007aff' : 'rgba(255,255,255,0.8)',
                opacity: disabled ? '0.3' : '1',
            }}
            onUbiClick={onClick}
        >
            {children}
        </button>
    );
}

VPEvents.on('vp:track:current', ({ track, index, total }) => {
    const prev = state.local.currentTrack;
    const prevId = prev?.id ?? null;
    const nextId = track?.id ?? null;
    const needLoad = prevId !== nextId;

    state.batch(() => {
        state.local.currentTrack = track;
        state.local.currentIndex = index;
        state.local.totalTracks = total;

        if (needLoad && track) {
            state.local.isLoading = true;
            state.local.mediaState = null;
        }
    });

    if (needLoad && track) {
        void loadCurrentTrack();
    }
});

/** 次のトラックへ進めた終わり（timeline の revision）と、自動再生を済ませた読み込み（同じものを二度扱わない）。 */
const handled = { endedRevision: 0, autoplayedLoadId: null as string | null };
VPEvents.on('vp:screen:state', (mediaState) => {
    heardFromScreen();
    const track = state.local.currentTrack;
    if (track && mediaState.source?.id && mediaState.source.id !== mediaIdFor(track)) return;
    state.batch(() => {
        state.local.mediaState = mediaState;
        state.local.isLoading = mediaState.status === 'loading';
        state.local.errorMessage = mediaState.error?.message ?? '';
    });
    // 作成時の自動再生: 部屋で最初の読み込み（timeline の revision が 1）が再生できる状態になったときだけ
    if (
        state.local.autoplay &&
        mediaState.status === 'ready' &&
        mediaState.timeline?.revision === 1 &&
        mediaState.loadId !== null &&
        mediaState.loadId !== handled.autoplayedLoadId
    ) {
        handled.autoplayedLoadId = mediaState.loadId;
        screen.play();
    }
    const timeline = mediaState.timeline;
    if (
        timeline?.phase === 'ended' &&
        timeline.revision > handled.endedRevision &&
        timeline.updatedBy === Ubi.myUserId
    ) {
        handled.endedRevision = timeline.revision;
        onNext();
    }
});

VPEvents.on('vp:playback:stop', () => {
    screen.pause();
    screen.seek(0);
});

VPEvents.on('vp:track:replay', () => {
    screen.seek(0);
    screen.play();
});

// スクリーンが（後から起動した・参照を付け替えたので）操作を受け付けた: 設定と今のトラックを送り直す
VPEvents.on('vp:screen:ready', () => {
    heardFromScreen();
    sendPreferences();
    resendCurrentTrack();
});

sendPreferences();
// プレイリストより後に起動したときのために、現トラックを問い合わせる
VPEvents.emit('vp:track:request', {}, VPRoute.playlist);
