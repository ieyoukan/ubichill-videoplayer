import { readFile } from 'node:fs/promises';
import ts from 'typescript';

/**
 * src/lib の TypeScript を変換して読み込む（テスト用）。型の import は消えるので、ほかのファイルを値で
 * import しない純関数のファイルに使う。呼ぶたびに別のモジュールとして読む。
 */
export async function loadTs(relativePath) {
    const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}#${crypto.randomUUID()}`);
}
