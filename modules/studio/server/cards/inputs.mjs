const bad = (message) => Object.assign(new Error(message), { status: 400 });

// 模型卡上的图片数量上限由多个角色共享，单值字段仍然只能写一次。
// 编辑图和参考图可能指向同一字段，必须按实际字段名判断。
export function setMediaField(body, { field, list }, value) {
  if (Object.hasOwn(body, field) && (!list || !Array.isArray(body[field]))) {
    throw bad(`素材字段「${field}」仅支持一个文件，请移除多余素材`);
  }
  if (list) (body[field] ||= []).push(value);
  else body[field] = value;
}

export function checkCardInputs(card, inputs) {
  if (card.inputError) throw bad(card.inputError);
  const wire = typeof card.wire === 'function' ? card.wireExtra : card.wire;
  if (!wire) return;
  const fields = Object.create(null);
  for (const { role } of inputs) {
    const slot = role === 'video' || role === 'audio' ? wire[role] : wire.images?.[role];
    if (slot) setMediaField(fields, slot, true);
  }
}
