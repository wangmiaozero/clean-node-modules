#!/usr/bin/env node
/*
  clean-node-modules
  Mode 1 (dir): 扫描指定目录，查找所有 node_modules，扫描结束后确认是否删除
  Mode 2 (all): 扫描当前电脑所有目录(根目录/全盘)，查找所有 node_modules，扫描结束后确认是否删除

  无参数启动(例如双击运行可执行文件)时，将进入交互菜单：
    1) 选择扫描指定目录
    2) 扫描当前电脑所有目录

  选项:
  -m, --mode <dir|all>        选择模式，默认 dir
  -p, --path <path>           mode=dir 时扫描起始目录(必填或在交互模式中选择)
  -y, --yes                   不询问，直接删除
  -n, --dry-run               仅展示将要删除的 node_modules，不实际删除
  -c, --concurrency <num>     并发读取目录数，默认 64
  -d, --max-depth <num>       最大递归深度(0=只看顶层)，默认无限
      --include-dot           包含以 . 开头的隐藏目录
      --exclude <a,b,c>       以逗号分隔的要跳过的目录名列表
  -h, --help                  显示帮助
*/

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const readline = require('readline');

const DEFAULT_DIR = '';

function printHelp() {
  const help = `clean-node-modules

用法:
  clean-node-modules [选项]

选项:
  -m, --mode <dir|all>        选择模式，默认 dir
  -p, --path <path>           mode=dir 时扫描起始目录(必填或在交互模式中选择)
  -y, --yes                   不询问，直接删除
  -n, --dry-run               仅展示将要删除的 node_modules，不实际删除
  -c, --concurrency <num>     并发读取目录数，默认 64
  -d, --max-depth <num>       最大递归深度(0=只看顶层)，默认无限
      --include-dot           包含以 . 开头的隐藏目录
      --exclude <a,b,c>       以逗号分隔的要跳过的目录名列表
  -h, --help                  显示帮助

示例:
  # 交互模式(无参数): 双击运行或直接执行
  clean-node-modules

  # 模式1: 扫描指定目录并直接删除
  clean-node-modules --mode dir --path /path/to/projects --yes

  # 模式1: 仅查看(不删除)
  clean-node-modules -n

  # 模式2: 扫描整机根目录(可能较慢)并交互确认
  clean-node-modules --mode all

  # 模式2: 扫描整机根目录并直接删除
  clean-node-modules -m all -y
`;
  process.stdout.write(help);
}

function parseArgs(argv) {
  const args = {
    mode: 'dir',
    basePath: '',
    yes: false,
    dryRun: false,
    includeDot: false,
    exclude: new Set(),
    concurrency: 64,
    maxDepth: Infinity,
    help: false
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { args.help = true; }
    else if (a === '-m' || a === '--mode') { args.mode = String(argv[++i] || 'dir'); }
    else if (a === '-p' || a === '--path') { args.basePath = String(argv[++i] || ''); }
    else if (a === '-y' || a === '--yes') { args.yes = true; }
    else if (a === '-n' || a === '--dry-run') { args.dryRun = true; }
    else if (a === '-c' || a === '--concurrency') { args.concurrency = Math.max(1, Number(argv[++i] || 64)); }
    else if (a === '-d' || a === '--max-depth') {
      const v = argv[++i];
      args.maxDepth = (v == null) ? Infinity : (v === 'inf' ? Infinity : Math.max(0, Number(v)));
    }
    else if (a === '--include-dot') { args.includeDot = true; }
    else if (a === '--exclude') {
      const list = String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
      for (const n of list) args.exclude.add(n);
    }
    else if (!a.startsWith('-')) {
      // 兼容: 位置参数作为 path
      args.basePath = a;
    }
  }
  return args;
}

function createDefaultExclude(mode) {
  const base = new Set([
    '.git', '.hg', '.svn', '.cache', '.idea', '.DS_Store',
    'dist', 'build', 'out', 'coverage', '.pnpm-store', '.npm', '.yarn', '.nvm', '.cargo', '.vscode',
    // iOS/Android 产物
    'Pods', 'DerivedData', 'android', 'ios'
  ]);
  if (mode === 'all') {
    // 在用户目录下常见的大体量或无关目录
    ['Library', 'Applications', 'Movies', 'Music', 'Pictures', 'Public',
     'Downloads', 'Desktop'].forEach(d => base.add(d));
  }
  return base;
}

async function findNodeModules(startPaths, options) {
  const { includeDot, exclude, concurrency, maxDepth } = options;
  const found = [];
  const queue = [];
  for (const p of startPaths) queue.push({ dir: p, depth: 0 });

  let active = 0;
  let resolved = false;
  return await new Promise((resolve) => {
    const step = () => {
      if (resolved) return;
      while (active < concurrency && queue.length > 0) {
        const { dir, depth } = queue.shift();
        active++;
        fsp.readdir(dir, { withFileTypes: true }).then(async (ents) => {
          for (const ent of ents) {
            if (!ent.isDirectory()) continue;
            const name = ent.name;
            if (name === 'node_modules') {
              found.push(path.join(dir, name));
              continue;
            }
            if (!includeDot && name.startsWith('.')) continue;
            if (exclude.has(name)) continue;
            if (maxDepth !== Infinity && depth >= maxDepth) continue;
            // 跳过符号链接
            if (typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink()) continue;
            const child = path.join(dir, name);
            queue.push({ dir: child, depth: depth + 1 });
          }
        }).catch(() => { /* 忽略权限/IO 错误 */ }).finally(() => {
          active--;
          if (queue.length === 0 && active === 0 && !resolved) {
            resolved = true;
            resolve(found);
          } else {
            step();
          }
        });
      }
    };
    step();
  });
}

async function promptYesNo(message) {
  return await new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${message} (y/N) `, (answer) => {
      rl.close();
      const a = String(answer || '').trim().toLowerCase();
      resolve(a === 'y' || a === 'yes');
    });
  });
}

async function promptMenu() {
  return await new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    process.stdout.write('请选择:\n1) 扫描指定目录\n2) 扫描当前电脑所有目录\n');
    rl.question('输入数字(1/2): ', (answer) => {
      rl.close();
      const a = String(answer || '').trim();
      resolve(a === '2' ? '2' : '1');
    });
  });
}

async function promptInput(message, def = '') {
  return await new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(def ? `${message} [默认: ${def}] ` : `${message} `, (answer) => {
      rl.close();
      const v = String(answer || '').trim();
      resolve(v || def);
    });
  });
}

function getAllScanStartPaths() {
  if (process.platform === 'win32') {
    const drives = [];
    for (let code = 65; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      const drive = `${letter}:\\`;
      try { if (fs.existsSync(drive)) drives.push(drive); } catch {}
    }
    return drives.length ? drives : ['C:\\'];
  }
  return ['/'];
}

async function deleteAll(paths, { dryRun, concurrency }) {
  if (paths.length === 0) return { succeeded: 0, failed: 0 };
  if (dryRun) {
    for (const p of paths) process.stdout.write(`[dry-run] will delete: ${p}\n`);
    return { succeeded: 0, failed: 0 };
  }
  let succeeded = 0;
  let failed = 0;
  const queue = paths.slice();
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, () => (async () => {
    while (queue.length > 0) {
      const target = queue.shift();
      try {
        await fsp.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        process.stdout.write(`[deleted] ${target}\n`);
        succeeded++;
      } catch (err) {
        process.stderr.write(`[failed ] ${target} -> ${err && err.message ? err.message : err}\n`);
        failed++;
      }
    }
  })());
  await Promise.all(workers);
  return { succeeded, failed };
}

function formatPreview(list, max = 30) {
  if (list.length <= max) return list.join('\n');
  const head = list.slice(0, Math.ceil(max / 2));
  const tail = list.slice(-Math.floor(max / 2));
  return head.join('\n') + `\n... (${list.length - head.length - tail.length} more) ...\n` + tail.join('\n');
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  // 无参数(例如双击运行) -> 进入交互菜单
  if (process.argv.length <= 2 && process.stdin.isTTY && process.stdout.isTTY) {
    const choice = await promptMenu();
    if (choice === '1') {
      const p = await promptInput('请输入要扫描的目录路径(例如 /Users/xxx/projects):');
      if (!p) {
        process.stdout.write('未提供路径，已取消\n');
        process.exit(1);
      }
      args.mode = 'dir';
      args.basePath = p;
    } else {
      args.mode = 'all';
      args.basePath = '';
    }
  }

  const exclude = createDefaultExclude(args.mode);
  for (const n of args.exclude) exclude.add(n);

  let startPaths;
  if (args.mode === 'all') {
    // 默认覆盖整机根目录；如指定 --path 则从该路径开始
    if (args.basePath) {
      startPaths = [path.resolve(args.basePath)];
    } else {
      startPaths = getAllScanStartPaths();
    }
    process.stdout.write(`模式: all\n扫描起点: ${startPaths.join(', ')}\n`);
  } else {
    if (!args.basePath) {
      if (process.stdin.isTTY && process.stdout.isTTY) {
        const p = await promptInput('请输入要扫描的目录路径(例如 /Users/xxx/projects):');
        if (!p) {
          process.stderr.write('错误: mode=dir 必须提供 --path 或在交互中输入路径\n');
          process.exit(1);
        }
        args.basePath = p;
      } else {
        process.stderr.write('错误: mode=dir 必须提供 --path\n');
        process.exit(1);
      }
    }
    const p = path.resolve(args.basePath);
    startPaths = [p];
    process.stdout.write(`模式: dir\n扫描起点: ${p}\n`);
  }

  const t0 = Date.now();
  const found = await findNodeModules(startPaths, {
    includeDot: args.includeDot,
    exclude,
    concurrency: args.concurrency,
    maxDepth: args.maxDepth
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(2);

  if (found.length === 0) {
    process.stdout.write(`扫描完成(${dt}s): 没有发现 node_modules\n`);
    process.exit(0);
  }

  process.stdout.write(`扫描完成(${dt}s): 共发现 ${found.length} 处 node_modules\n`);
  process.stdout.write(formatPreview(found) + '\n');

  if (args.dryRun) {
    process.stdout.write('dry-run: 不会进行删除\n');
    process.exit(0);
  }

  let confirmed = args.yes;
  if (!confirmed) {
    confirmed = await promptYesNo(`确认删除以上 ${found.length} 个 node_modules?`);
  }
  if (!confirmed) {
    process.stdout.write('已取消删除\n');
    process.exit(0);
  }

  const { succeeded, failed } = await deleteAll(found, { dryRun: false, concurrency: args.concurrency });
  process.stdout.write(`完成: 删除成功 ${succeeded}，失败 ${failed}\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`错误: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});


