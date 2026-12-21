// 长期保留的树：按目录名认。它们不是某个任务的临时树，没有「做完」的时候，audit 不建议收、done 默认拒绝。
export const KEEP_TREES = {
  'claude-bridge-test': '测试服的检出（cloudflared-test.yml 等配置在里面）',
  'cb-apk618': '出包工作树，两棵轮流用',
  'cb-apk619': '出包工作树，两棵轮流用',
  'cb-release': '发版执行者（scripts/release.mjs）专用的出包工作树，别的会话不要切它',
};

// 新树的命名沿用现有做法：主目录同级的 cb-<名>，分支 feat/<名>。
export const DIR_PREFIX = 'cb-';
export const BRANCH_PREFIX = 'feat/';
export const MAIN_REF = 'refs/heads/main';
