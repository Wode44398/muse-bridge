import { t } from '../i18n.js';

export function styleFields() {
  const levels = [
    { value: 'less', label: t('更少') },
    { value: '', label: t('默认') },
    { value: 'more', label: t('更多') },
  ];
  return [
    { key: 'baseStyle', title: t('基础风格和语气'), opts: [
      { value: '', label: t('默认'), desc: t('清晰、中性') },
      { value: 'professional', label: t('专业'), desc: t('措辞严谨，条理清晰') },
      { value: 'friendly', label: t('友好'), desc: t('亲切自然，注重交流') },
      { value: 'candid', label: t('坦率'), desc: t('直指问题，提出具体建议') },
      { value: 'quirky', label: t('俏皮'), desc: t('轻松幽默，善用比喻') },
      { value: 'efficient', label: t('高效'), desc: t('结论优先，简明扼要') },
      { value: 'cynical', label: t('犀利'), desc: t('直白，带有冷幽默和讽刺') },
    ] },
    { key: 'warmth', title: t('亲和力'), opts: levels },
    { key: 'enthusiasm', title: t('热情程度'), opts: levels },
    { key: 'formatting', title: t('标题和列表'), opts: levels },
    { key: 'emoji', title: t('表情符号'), opts: levels },
  ];
}

export const styleDefaults = () => Object.fromEntries(styleFields().map(({ key }) => [key, '']));
export const customized = prefs => styleFields().some(({ key }) => prefs[key]);
export const styleScope = () => t('适用于 Bridge 的 Codex 对话，下一轮生效。');
