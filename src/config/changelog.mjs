// 每一版更新了什么（设置 › 关于 › 更新日志、电脑设置 › 连接与更新 › 更新日志读它）。
// 数据在同目录 changelog.json：新的在前，一版一行 { code, name, date, title, notes }。
// 发版用 scripts/bump-version.mjs，它同时改 versions.mjs 和这份数据；别手改，也别在 versions.mjs 里留「原 notes」注释。
// 当前这一版的 notes 必须和 versions.mjs 的 APP_RELEASE_NOTES 逐字一致——build-apk.ps1 出包前用 `bump-version.mjs --check` 核对。
import { readFileSync } from 'node:fs';

const raw = JSON.parse(readFileSync(new URL('./changelog.json', import.meta.url), 'utf8'));

export const CHANGELOG = Object.freeze(raw.map((e) => Object.freeze({
  code: Number(e.code), name: String(e.name || ''), date: String(e.date || ''), title: String(e.title || ''), notes: String(e.notes || ''),
})));

const byCode = new Map(CHANGELOG.map((e) => [e.code, e]));
export const releaseOf = (code) => byCode.get(Number(code)) || null;
