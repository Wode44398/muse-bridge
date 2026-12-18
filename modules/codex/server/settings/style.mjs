// 桌面端的个性化特征不属于 CLI 的旧 personality 枚举。逐轮提供偏好，避免预热线程固定旧语气。
const tones = {
  professional: '用专业、严谨的措辞，条理清楚，适合正式场合。',
  friendly: '用亲切、自然的交谈语气，认真回应用户的感受和想法。',
  candid: '坦率直言，主动指出问题并给出具体可行的建议。',
  quirky: '轻松俏皮，适当使用新鲜的比喻和幽默。',
  efficient: '直接给出结论和必要步骤，省略寒暄、重复和无关延伸。',
  cynical: '适当使用克制的冷幽默和讽刺，针对事情，尊重用户。',
};
const traits = {
  warmth: ['保持客观克制，减少情感表达。', '语气温暖体贴，关注用户的处境。'],
  enthusiasm: ['保持平静，减少感叹和夸张的措辞。', '适当表达热情和鼓励，语气更有活力。'],
  formatting: ['优先用连贯的短段落，少用标题和列表。', '多用简明的小标题和列表组织信息。'],
  emoji: ['尽量不用表情符号。', '自然地多用一些贴合语境的表情符号。'],
};
const levels = Object.freeze(['less', 'more']);
export const styleChoices = {
  baseStyle: Object.freeze(Object.keys(tones)),
  ...Object.fromEntries(Object.keys(traits).map(k => [k, levels])),
};

export function styleContext(context, prefs) {
  const lines = [Object.hasOwn(tones, prefs.baseStyle) ? tones[prefs.baseStyle] : ''];
  for (const [key, [less, more]] of Object.entries(traits)) {
    if (prefs[key] === 'less') lines.push(less);
    if (prefs[key] === 'more') lines.push(more);
  }
  const style = lines.filter(Boolean).join(' ');
  if (!style) return context;
  return { ...context, 'bridge.style': { kind: 'application', value:
    '本轮回复风格偏好（仅用于对话，具体任务要求和自定义指令优先，单项偏好优先于整体语气）：' + style } };
}
