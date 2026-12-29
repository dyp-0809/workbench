const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const staged = process.argv.includes('--staged');
const paths = (staged ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z') : git('ls-files', '-z')).split('\0').filter(Boolean);
const secret = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|AKIA|AIza|xox[baprs]-)[\w-]{18,}|https:\/\/api\.day\.app\/[a-zA-Z0-9_-]{15,}|\b(?:password|apiKey|deviceKey|token|secret)\s*[:=]\s*['"][\w+/=-]{28,}['"]/i;
for (const file of paths) {
  if (!staged && !fs.existsSync(file)) continue;
  const content = staged ? git('show', ':' + file) : fs.readFileSync(file, 'utf8');
  if (/\.(?:sqlite(?:[.-].*)?|db|key|pem|wbenc)$|(^|\/)\.env(?!\.example$)(?:\.|$)/i.test(file) || secret.test(file.startsWith('tests/') ? content.replaceAll('correct-horse-battery-staple', '').replaceAll('ghp-test-secret-never-return', '') : content)) {
    console.error('请检查可能的敏感内容', file);
    process.exitCode = 1;
  }
  if (!staged && /^(scripts|local-hub|tests)\/.*\.js$/.test(file)) execFileSync(process.execPath, ['--check', file]);
}
