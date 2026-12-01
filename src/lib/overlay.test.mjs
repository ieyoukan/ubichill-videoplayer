import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { nextOverlay, OVERLAY_HIDE_MS } = await loadTs('./overlay.ts');
const HIDE = OVERLAY_HIDE_MS;
const STEP = 50;
/** from から to まで（to を含む）STEP ごとの時刻。 */
const times = (from, to) => Array.from({ length: Math.floor((to - from) / STEP) + 1 }, (_, i) => from + i * STEP);

/** worker と同じように、checkIn ごとに tick を送る偽の時計。 */
function simulate({ events, until, pinnedAt = () => false }) {
    const state = { shownAt: null, nextTick: null };
    const visibleAt = new Map();
    const queue = [...events].sort((a, b) => a.at - b.at);
    for (const now of times(0, until)) {
        const fire = (event) => {
            const step = nextOverlay(state.shownAt, event, now, pinnedAt(now));
            state.shownAt = step.shownAt;
            state.nextTick = step.checkIn === null ? null : now + step.checkIn;
        };
        while (queue.length > 0 && queue[0].at <= now) fire(queue.shift().event);
        if (state.nextTick !== null && state.nextTick <= now) fire('tick');
        visibleAt.set(now, pinnedAt(now) || state.shownAt !== null);
    }
    return visibleAt;
}

test('タップで出し、もう一度のタップで隠す', () => {
    const shown = nextOverlay(null, 'tap', 1000, false);
    assert.deepEqual(shown, { shownAt: 1000, checkIn: HIDE });
    assert.deepEqual(nextOverlay(shown.shownAt, 'tap', 1500, false), { shownAt: null, checkIn: null });
});

test('操作しないと数秒で隠れ、操作するたびに延びる', () => {
    const visible = simulate({
        events: [
            { at: 0, event: 'tap' },
            { at: 2000, event: 'interact' },
        ],
        until: 8000,
    });
    assert.equal(visible.get(2000 + HIDE - 50), true);
    assert.equal(visible.get(2000 + HIDE), false);
    assert.equal(visible.get(8000), false);
});

test('pinned の間は隠さず、外れたあと隠れる', () => {
    const pinnedAt = (now) => now >= 1000 && now < 7000;
    const visible = simulate({ events: [{ at: 0, event: 'tap' }], until: 12000, pinnedAt });
    for (const now of times(0, 7000 - STEP)) assert.equal(visible.get(now), true, `${now}`);
    assert.equal(visible.get(7000 + HIDE), false);
    assert.equal(visible.get(12000), false);
});

test('pinned の間のタップ・tick は隠さず、出した時刻を今にする', () => {
    assert.deepEqual(nextOverlay(500, 'tap', 1000, true), { shownAt: 1000, checkIn: HIDE });
    assert.deepEqual(nextOverlay(null, 'tap', 1000, true), { shownAt: 1000, checkIn: HIDE });
    assert.deepEqual(nextOverlay(0, 'tick', 60_000, true), { shownAt: 60_000, checkIn: HIDE });
});

test('隠れているときの tick はタイマーを残さない', () => {
    assert.deepEqual(nextOverlay(null, 'tick', 1000, false), { shownAt: null, checkIn: null });
    assert.deepEqual(nextOverlay(null, 'tick', 1000, true), { shownAt: null, checkIn: null });
});

test('期限の前の tick は残りの時間だけ待つ。ちょうど期限で隠す', () => {
    assert.deepEqual(nextOverlay(1000, 'tick', 1000 + HIDE - 1, false), { shownAt: 1000, checkIn: 1 });
    assert.deepEqual(nextOverlay(1000, 'tick', 1000 + HIDE, false), { shownAt: null, checkIn: null });
});

test('時計が戻っても・壊れた値でも、待つ時間は 0〜隠すまでの時間に収まる', () => {
    const values = [-1e12, -1, 0, 1, 999, HIDE, 1e12, Number.NaN, Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY];
    for (const shownAt of [null, ...values]) {
        for (const now of values) {
            for (const event of ['tap', 'interact', 'tick']) {
                for (const pinned of [false, true]) {
                    const step = nextOverlay(shownAt, event, now, pinned);
                    const label = `${shownAt} ${event} ${now} ${pinned}`;
                    if (step.checkIn !== null) {
                        assert.ok(step.checkIn >= 0 && step.checkIn <= HIDE, label);
                    }
                    if (step.shownAt === null) assert.equal(step.checkIn, null, label);
                }
            }
        }
    }
    // 時計が 1 時間戻った: 1 時間出したままにはせず、今から数え直す
    assert.deepEqual(nextOverlay(3_600_000, 'tick', 0, false), { shownAt: 0, checkIn: HIDE });
});
