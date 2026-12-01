import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './loadTs.mjs';

const { controllersOf, withController, CONTROLS_TYPE } = await loadTs('./controllers.ts');

const SCREEN = 'tv';
const controls = (id, screen, extra = {}) => ({
    id,
    entityId: `${id}-entity`,
    type: CONTROLS_TYPE,
    data: { screen, playlist: 'playlist' },
    ...extra,
});
const ids = (set) => [...set].sort();

test('シーンから、このスクリーンを screen で指している controls だけを選ぶ', () => {
    const scene = [
        controls('c1', SCREEN),
        controls('c2', 'other-tv'),
        controls('c3', SCREEN),
        { id: 's1', entityId: SCREEN, type: 'video-player:screen', data: { url: '' } },
        // 型が違えば screen を持っていても数えない
        { id: 'x1', type: 'other-mod:controls', data: { screen: SCREEN } },
    ];
    assert.deepEqual(ids(controllersOf(scene, SCREEN)), ['c1', 'c3']);
    assert.deepEqual(ids(controllersOf(scene, 'other-tv')), ['c2']);
    assert.deepEqual(ids(controllersOf(scene, 'nobody')), []);
});

test('自分の Entity の id が無い・壊れた一覧・未設定の参照では、操作されていないとする', () => {
    const scene = [controls('c1', SCREEN), controls('c2', ''), controls('c3', undefined)];
    for (const self of [undefined, '']) assert.equal(controllersOf(scene, self).size, 0, String(self));
    // 未設定の参照（空文字）を、id が空のスクリーンと取り違えない
    assert.equal(controllersOf([controls('c2', '')], '').size, 0);
    for (const value of [null, undefined, {}, 'c1', 42]) assert.equal(controllersOf(value, SCREEN).size, 0);
    const broken = [
        null,
        'c1',
        [controls('c1', SCREEN)],
        { ...controls('c1', SCREEN), id: 42 },
        { ...controls('c1', SCREEN), data: null },
        { ...controls('c1', SCREEN), data: [SCREEN] },
        { ...controls('c1', SCREEN), data: { screen: [SCREEN] } },
        { ...controls('c1', SCREEN), data: { screen: { id: SCREEN } } },
    ];
    assert.equal(controllersOf(broken, SCREEN).size, 0);
});

test('controls の更新: 指すようになれば足し、付け替えたら外し、変わらなければ同じ集合を返す', () => {
    const none = new Set();
    const added = withController(none, controls('c1', SCREEN), SCREEN);
    assert.deepEqual(ids(added), ['c1']);
    assert.equal(none.size, 0, '元の集合は書き換えない');
    // 同じ controls の音量などの更新では変わらない（シーンを読み直さないために同じ値を返す）
    assert.equal(withController(added, controls('c1', SCREEN, { transform: { x: 1 } }), SCREEN), added);
    // 別のスクリーンへ付け替えた
    const moved = withController(added, controls('c1', 'other-tv'), SCREEN);
    assert.deepEqual(ids(moved), []);
    // 関係の無い controls・controls でない Component・壊れた値は無視する
    for (const component of [
        controls('c9', 'other-tv'),
        { id: 's1', type: 'video-player:screen', data: {} },
        null,
        'c1',
        {},
    ]) {
        assert.equal(withController(added, component, SCREEN), added, JSON.stringify(component));
    }
    // 2 つの controls が指していて、1 つを付け替えても残りで操作されたまま
    const both = withController(added, controls('c2', SCREEN), SCREEN);
    assert.deepEqual(ids(withController(both, controls('c1', 'other-tv'), SCREEN)), ['c2']);
});
