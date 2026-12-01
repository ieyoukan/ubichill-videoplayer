/**
 * スクリーンを操作している controls を、シーン（Ubi.entity.query の結果）から求める純関数。
 *
 * controls の参照フィールド `screen` がスクリーンの Entity を指していれば、そのスクリーンは controls に操作される。
 * 指示が届くかどうか（Worker の起動の順・タブの裏での遅れ）ではなく、ワールドの配線で決める。
 */

export const CONTROLS_TYPE = 'video-player:controls';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** components のうち、screenEntityId の Entity を `screen` で指している controls の id。 */
export function controllersOf(components: unknown, screenEntityId: string | undefined): ReadonlySet<string> {
    if (!screenEntityId || !Array.isArray(components)) return new Set();
    const ids = components.flatMap((component) =>
        isRecord(component) &&
        component.type === CONTROLS_TYPE &&
        typeof component.id === 'string' &&
        isRecord(component.data) &&
        component.data.screen === screenEntityId
            ? [component.id]
            : [],
    );
    return new Set(ids);
}

/**
 * controls が 1 つ作られた・変わったときに反映する（Ubi の entity の知らせ）。controls でない・変わらないなら同じ集合を返す。
 * 消えたときは知らせが届かないので、呼び出し側がシーンを読み直す。
 */
export function withController(
    controllers: ReadonlySet<string>,
    component: unknown,
    screenEntityId: string | undefined,
): ReadonlySet<string> {
    if (!isRecord(component) || component.type !== CONTROLS_TYPE || typeof component.id !== 'string') {
        return controllers;
    }
    const pointing = controllersOf([component], screenEntityId).has(component.id);
    if (pointing === controllers.has(component.id)) return controllers;
    const id = component.id;
    return new Set(pointing ? [...controllers, id] : [...controllers].filter((other) => other !== id));
}
