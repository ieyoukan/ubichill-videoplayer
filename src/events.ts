/**
 * video-player Worker 間通信の単一スキーマ。
 *
 * 全 Worker (controls / screen / playlist / search) が同じ schema を import するので
 * type 文字列の typo と payload 不一致はコンパイル時に弾かれる。
 *
 * `Ubi.event.define()` は呼び出し Worker 内に閉じた registry を作る (handlers は
 * Worker ローカル)。各 Worker が独立にこのモジュールを評価し、各々の Ubi 経由で
 * 新しいインスタンスを得る — シングルトンではない。
 *
 * 相手は階層ではなく参照フィールドで決める（ワールド作者が Inspector で配線する）:
 *
 *   controls.screen   ──vp:screen:load / play / pause / seek / volume / visible──▶ screen
 *   screen ──vp:screen:ready / state──▶ 自分を参照している controls（referrers）
 *   controls.playlist ──vp:track:next/prev──▶ playlist
 *   search.playlist   ──vp:track:add───────▶ playlist
 *   playlist ──vp:track:current / replay / stop──▶ 自分を参照している controls・search（referrers）
 *
 * 動画はスクリーンが自分の枠の <video> に描く。controls は時計を持たず、指示を送って状態を受け取るだけ。
 * 指示はどの Worker からでも届きうるので、スクリーンは中身を確かめてから使う（lib/screenProtocol.ts）。
 * スクリーンが指示に従うのは、シーンで自分を `screen` で指す controls がいる間だけ（lib/controllers.ts）。
 */

import type {
    ComponentInstance,
    EmitOptions,
    MediaPresentation,
    MediaSource,
    MediaState,
    RefEmitOptions,
} from 'ubichill';

import type { LoopMode, Track } from './types';

type Empty = Record<string, never>;

/** Worker 間 emit の送り先。 */
export const VPRoute = {
    /** controls の参照フィールド `screen` が指すスクリーン。 */
    screen: { ref: 'screen' },
    /** controls・search の参照フィールド `playlist` が指すプレイリスト。 */
    playlist: { ref: 'playlist' },
    /** 自分（playlist・screen）を参照している Component。 */
    referrers: { scope: 'referrers' },
    /** playlist を参照している controls だけ。 */
    controls: { scope: 'referrers', targetType: 'video-player:controls' },
} as const satisfies Record<string, EmitOptions | RefEmitOptions>;

export const VPEvents = Ubi.event.define<{
    // ── controls → screen（再生の指示。スクリーンは controls 用の <video> に流す） ──
    'vp:screen:load': { source: MediaSource; presentation: MediaPresentation };
    'vp:screen:play': Empty;
    'vp:screen:pause': Empty;
    'vp:screen:seek': { time: number };
    /** この利用者の音量（0〜1）。 */
    'vp:screen:volume': { volume: number };
    /** false で映像を畳む（音声だけの再生）。 */
    'vp:screen:visible': { visible: boolean };
    // ── screen → 参照している controls ──
    /** スクリーンが controls に操作されるようになった。controls は音量・畳むかと今のトラックを送り直す。 */
    'vp:screen:ready': Empty;
    /** controls 用の <video> の状態（Host の MediaState をそのまま渡す）。 */
    'vp:screen:state': MediaState;
    // ── controls → playlist (トラック操作) ──
    'vp:track:next': { loop: LoopMode; shuffle: boolean };
    'vp:track:prev': Empty;
    // ── controls → playlist (起動時に現トラックを問い合わせる。起動順に依存しないため) ──
    'vp:track:request': Empty;
    // ── playlist → 参照している controls・search (現トラック通知) ──
    'vp:track:current': { track: Track | null; index: number; total: number };
    // ── search → playlist (新規トラック追加) ──
    'vp:track:add': { track: Track };
    // ── playlist → controls (末尾到達による再生停止) ──
    'vp:playback:stop': Empty;
    // ── playlist → controls (同トラック replay: loop='one' or 単一トラック loop='all') ──
    'vp:track:replay': Empty;
    // ── Ubi.media 由来 (screen 自身の <video> の状態) ──
    'media:stateChange': MediaState;
    // ── Host 由来 (screen の watchEntityTypes。controls が作られた・変わった) ──
    'entity:video-player:controls': ComponentInstance;
}>();
