// node --test 的自定义报告器：只输出失败用例所在的测试文件（每行一个，去重）。
// TAP 里的 location 指向定义用例的那一行，用例写在共用的帮手模块里时就落在帮手文件上，认不出是哪个测试文件；
// 事件里的 file 才是被跑的测试文件。
export default async function* failFiles(source) {
  const seen = new Set();
  for await (const ev of source) {
    if (ev.type !== 'test:fail') continue;
    const f = ev.data?.file;
    if (f && !seen.has(f)) { seen.add(f); yield f + '\n'; }
  }
}
