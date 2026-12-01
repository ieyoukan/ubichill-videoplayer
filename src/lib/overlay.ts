/**
 * スクリーンの操作バーを出す・隠す時間の決め方（純関数）。
 *
 * - タップで出し、もう一度タップで隠す。操作するたびに隠すまでの時間を延ばす。
 * - 何も操作しないまま OVERLAY_HIDE_MS 経つと隠す。
 * - pinned（リンク欄を開いている・何も読み込んでいない・失敗を見せている）の間は隠さない。
 *   pinned の間に tick が来たら、出した時刻を今にする（pinned の間は時間を数えない）。
 *
 * 時計が戻っても（端末の時刻合わせ）隠すまでの時間は OVERLAY_HIDE_MS を超えない。
 */

export const OVERLAY_HIDE_MS = 3000;

export type OverlayEvent = 'tap' | 'interact' | 'tick';

export interface OverlayStep {
    /** 出した（最後に操作した）時刻。null は隠している。 */
    shownAt: number | null;
    /** 次に tick を送るまでの ms。null は送らない。 */
    checkIn: number | null;
}

const HIDDEN: OverlayStep = { shownAt: null, checkIn: null };
const shown = (now: number): OverlayStep => ({ shownAt: now, checkIn: OVERLAY_HIDE_MS });

export function nextOverlay(shownAt: number | null, event: OverlayEvent, now: number, pinned: boolean): OverlayStep {
    if (!Number.isFinite(now)) return { shownAt, checkIn: shownAt === null ? null : OVERLAY_HIDE_MS };
    if (event === 'interact') return shown(now);
    if (event === 'tap') return pinned || shownAt === null ? shown(now) : HIDDEN;
    if (shownAt === null) return HIDDEN;
    if (pinned) return shown(now);
    const elapsed = now - shownAt;
    // 時計が戻った・壊れた値は「今出した」とみなす
    if (!(elapsed >= 0)) return shown(now);
    return elapsed >= OVERLAY_HIDE_MS ? HIDDEN : { shownAt, checkIn: OVERLAY_HIDE_MS - elapsed };
}
