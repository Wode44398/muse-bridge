import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { csAsk } from './claudeSettingsAsk.js';
import { CLAUDE_SETTINGS } from '../../../src/config/claude-settings.mjs';

test('注册表标了要确认的开关：往放宽那边拨都有话问，往回拨和别的项不问', () => {
  const marked = CLAUDE_SETTINGS.filter((s) => s.confirm);
  assert.ok(marked.length >= 2);
  for (const s of CLAUDE_SETTINGS) {
    const loosens = s.confirm ? s.confirm !== 'off' : null;
    for (const v of [true, false]) {
      const a = csAsk(s.key, v);
      if (v !== loosens) assert.equal(a, null, `${s.key} → ${v}`);
      else assert.ok(a.title && a.body && a.yes, `${s.key} → ${v}`);
    }
  }
});

test('旧的两套外壳里，这几项的开关都走会先问的那条，不直接写', () => {
  const src = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  for (const p of ['components/settings/collab/DeskPages.svelte', 'components/settings/collab/TouchPages.svelte']) {
    assert.doesNotMatch(src(p), /setVal\('userOnlyCards'/, p);
    assert.match(src(p), /toggleCs\('userOnlyCards'/, p);
  }
  assert.match(src('components/settings/ios/SettingsDialogs.svelte'), /\{#if cl\.csAsk\}/);
  assert.match(src('desktop/settings/SettingsDesktop.svelte'), /D\.clp\.csAsk\}/);
});
