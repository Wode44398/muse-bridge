#!/usr/bin/env node
// 样稿台命令行。用法见 web/demokit/README.md。
//   node web/demokit/cli.mjs new <名字> [--title 标题] [--dir 放在哪]
//   node web/demokit/cli.mjs dev <样稿目录> [--port N]
//   node web/demokit/cli.mjs build <样稿目录> [--debug]
//   node web/demokit/cli.mjs check <样稿目录> [--device phone,desktop] [--theme dark] [--variant new] [--scenario open] [--quick]
//   node web/demokit/cli.mjs check --plan <检测计划.json>        （检测正式版页面）
import { parseArgs } from './cli/args.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const { pos, opt } = parseArgs(rest);

try {
  if (cmd === 'new') {
    const { scaffold } = await import('./cli/new.mjs');
    const root = scaffold(pos[0], { dir: opt.dir, title: opt.title });
    const { build } = await import('./cli/build.mjs');
    await build(root);
    console.log('已建好：' + root);
  } else if (cmd === 'dev') {
    const { dev } = await import('./cli/dev.mjs');
    await dev(pos[0], { port: opt.port ? +opt.port : 0 });
  } else if (cmd === 'build') {
    const { build } = await import('./cli/build.mjs');
    await build(pos[0], { debug: !!opt.debug });
  } else if (cmd === 'check') {
    const { check } = await import('./check/run.mjs');
    const r = await check(pos[0], opt);
    process.exitCode = r.code;
  } else {
    console.log('样稿台：new | dev | build | check，用法见 web/demokit/README.md');
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  console.error(e?.stack || e);
  process.exitCode = 1;
}
