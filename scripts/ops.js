const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');
process.chdir(root);
const [command, ...args] = process.argv.slice(2);
const run = (cmd, ...argv) => execFileSync(cmd, argv, { stdio: 'inherit' });
const npm = (...argv) => run('npm', ...argv);
const domain = 'gui/' + process.getuid();
const hub = domain + '/com.x-assistant.content-hub';
const agent = 'com.workbench.backup';
const dist = path.resolve('packages/shell/dist');

async function health(attempts = 1) {
  for (let i = 0; i < attempts; i++) {
    try {
      const get = route => fetch('http://127.0.0.1:4318' + route, { signal: AbortSignal.timeout(2000) });
      const status = await get('/v1/health');
      const page = await get('/');
      const html = await page.text();
      if (status.ok && (await status.json()).ok && page.ok && html.includes('<title>工作台</title>')) {
        console.log('工作台在线 http://127.0.0.1:4318/');
        return;
      }
    } catch {}
    await wait(500);
  }
  throw Error('工作台健康检查失败，请检查 ~/Library/Logs/workbench');
}

function installBackup() {
  const dir = path.join(os.homedir(), 'Library/LaunchAgents');
  const logs = path.join(os.homedir(), 'Library/Logs/workbench');
  for (const folder of [dir, logs]) fs.mkdirSync(folder, { recursive: true });
  const plist = path.join(dir, agent + '.plist');
  const settings = {
    Label: agent, ProgramArguments: [process.execPath, __filename, 'auto'],
    StartCalendarInterval: { Hour: 3, Minute: 0 }, RunAtLoad: true,
    StandardErrorPath: path.join(logs, 'backup.error.log'),
    StandardOutPath: path.join(logs, 'backup.log')
  };
  execFileSync('plutil', ['-convert', 'xml1', '-o', plist, '-'], { input: JSON.stringify(settings) });
  try { execFileSync('launchctl', ['bootout', domain + '/' + agent], { stdio: 'ignore' }); } catch {}
  run('launchctl', 'bootstrap', domain, plist);
}

async function deploy(ops) {
  const fresh = !fs.existsSync(ops.data);
  if (!fresh) ops.backup('deploy');
  npm('run', 'check');
  npm('test');
  const stage = fs.mkdtempSync(path.resolve('packages/shell/.build-'));
  try {
    npm('run', 'build:hub', '--', '--outDir', stage);
    // Publish hashed assets first. Existing clients may still request old chunks.
    fs.mkdirSync(dist, { recursive: true });
    for (const name of fs.readdirSync(stage)) {
      if (name !== 'index.html') fs.cpSync(path.join(stage, name), path.join(dist, name), { recursive: true });
    }
    fs.renameSync(path.join(stage, 'index.html'), path.join(dist, 'index.html'));
    npm('run', 'install:hub');
    await health(20);
    if (fresh) ops.backup('deploy');
    installBackup();
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

async function main() {
  if (command === 'setup') {
    if (process.version !== 'v' + fs.readFileSync('.nvmrc', 'utf8').trim()) throw Error('请先执行 nvm use');
    const git = (...argv) => execFileSync('git', argv, { encoding: 'utf8' }).trim();
    const hook = git('rev-parse', '--git-path', 'hooks/pre-commit');
    if (!fs.existsSync(hook) && !git('config', '--list', '--name-only').split('\n').includes('core.hookspath')) {
      git('config', '--local', 'core.hooksPath', '.githooks');
    }
    npm('ci', '--no-audit', '--no-fund');
  }
  const ops = require('./backup');
  switch (command) {
    case 'auto':
      try { ops.backup('auto'); }
      catch (error) {
        await ops.notify().catch(() => console.error('Bark 未配置或通知失败'));
        throw error;
      }
      break;
    case 'backup': ops.backup(); break;
    case 'migrate:export': ops.backup('migration'); break;
    case 'restore':
    case 'migrate:import': {
      const [file, target, recovery] = args;
      if (!file || (!target && command === 'restore')) throw Error('参数为备份文件、未占用的目标目录、可选密钥路径');
      ops.restore(file, path.resolve(target || ops.data), recovery);
      console.log('已恢复到', target || ops.data);
      break;
    }
    case 'setup':
      if (args.length) {
        if (args.length !== 2) throw Error('迁移安装需要备份文件及密钥路径');
        ops.restore(args[0], ops.data, args[1]);
      }
      return deploy(ops);
    case 'deploy': return deploy(ops);
    case 'restart': run('launchctl', 'kickstart', '-k', hub); return health(20);
    case 'status':
    case 'doctor': {
      if (command === 'doctor') {
        console.log('Node', process.version, 'SQLite', require('better-sqlite3/package.json').version);
        if (process.version !== 'v' + fs.readFileSync('.nvmrc', 'utf8').trim()) throw Error('Node 版本偏离 .nvmrc');
        fs.accessSync(path.join(dist, 'index.html'));
        ops.snapshot(ops.data);
        for (const label of [hub, domain + '/' + agent]) execFileSync('launchctl', ['print', label]);
      }
      const latest = fs.readdirSync(ops.vault).filter(n => /^auto-\d{13}\.wbenc$/.test(n)).sort().pop();
      console.log('最近自动备份', latest || '暂无');
      if (command === 'doctor') {
        if (!latest || Date.now() - Number(latest.slice(5, 18)) > 36 * 3600000) throw Error('缺少近期自动备份');
        ops.verify(path.join(ops.vault, latest), fs.readFileSync(ops.key, 'utf8').trim());
      }
      return health();
    }
    default: throw Error('未知命令');
  }
}
main().catch(error => { console.error(new Date().toISOString(), error.message); process.exitCode = 1; });
