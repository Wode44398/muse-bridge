// 适配层 · Codex 只存在此设备上的几项（bridge-codex-prefs）。声音是 Codex 自己的完成提示音，和「通知」里的声音是两回事。
import { codexPrefs, setCodexPref } from '../../../lib/codex/prefs.svelte.js';
import { chime } from '../../../lib/codex/feedback.js';
import { loadPetPreviews, loadPets, petLabel, pets } from '../../../lib/codex/pets.svelte.js';
import { ready } from '../../adapters/cell.js';
import PetArt from './parts/PetArt.svelte';

const BOOL = ['splitUltra', 'sound', 'pet', 'haptics', 'promptSuggestions', 'brief', 'tokenUsage', 'tokenSpeed'];
// 缩略图是组件，Cards 画它时不给属性：一个角色配一个
/** @type {Map<string, any>} */
const art = new Map();
const artOf = (name) => { if (!art.has(name)) art.set(name, (/** @type {any} */ $$anchor) => /** @type {any} */ (PetArt)($$anchor, { name })); return art.get(name); };

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'codexLocal', ext: 'codex', local: true,
  async load() { await loadPets(); if (codexPrefs.pet) loadPetPreviews(); return true; },
  open() { $effect(() => { if (codexPrefs.pet && pets.available.length) loadPetPreviews(); }); },
  cell(key) {
    if (BOOL.includes(key)) return ready(!!codexPrefs[key]);
    // 服务器上装了 Codex 桌面版才有素材，没有就整行不出
    if (key === 'pets') return pets.loaded ? ready(pets.available.length > 0) : { value: undefined, state: 'ok', load: 'loading' };
    if (key === 'petName') return ready(codexPrefs.petName, { options: pets.available.map((name) => ({ value: name, label: petLabel(name), art: artOf(name) })) });
    return undefined;
  },
  async send(key, v) { setCodexPref(key, key === 'petName' ? v : !!v); return {}; },
  async act(key) { if (key === 'hear') await chime({ force: true }); },
};
