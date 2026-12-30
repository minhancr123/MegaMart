// The original pre-fix observations are preserved in readiness-probe-results.json.
// Regressions now exercise the actual compiled application and PostgreSQL transactions.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
if (!process.env.TEST_DATABASE_URL) {
  console.error('Set TEST_DATABASE_URL to a disposable PostgreSQL database named megamart_integrity_test. See docs/business-integrity-fixes.md.');
  process.exit(1);
}
const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'test:business'], { cwd: path.resolve(__dirname, '../../server'), env: process.env, stdio: 'inherit' });
process.exit(result.status ?? 1);
