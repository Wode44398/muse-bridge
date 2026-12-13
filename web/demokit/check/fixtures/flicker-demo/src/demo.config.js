// 闪动检测的标定样稿：每个版本故意带一种已知毛病（good 是干净的对照），selftest.mjs 拿它核对检测结果。
export default {
  id: 'flicker-fixture',
  title: '闪动检测标定',
  variants: [
    { id: 'good', label: '干净' },
    { id: 'split', label: '两只表' },
    { id: 'blip', label: '换材质闪一帧' },
    { id: 'key', label: '新旧同时占位' },
    { id: 'fight', label: '抢属性' },
  ],
  themes: ['dark'],
  devices: ['phone'],
  scenarios: [{ id: 'open', label: '展开', run: (s) => s.open(), duration: 600 }],
};
