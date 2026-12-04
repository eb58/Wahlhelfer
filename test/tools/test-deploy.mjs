// Linux ist hier Teil des Tests: symbolische Links und atomarer rename wie beim Hoster.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const archiveOptions = [];
if (process.platform === 'win32') {
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'test/tools/deploy-powershell.ps1'], { cwd: root, stdio: 'inherit' });
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'server/deploy.ps1', '-SkipUpload'], { cwd: root, stdio: 'inherit' });
  const release = readFileSync(new URL('../../.deploy/wahlassistent/version.txt', import.meta.url), 'utf8').trim();
  archiveOptions.push('-e', `WAHL_DEPLOY_ARCHIVE=/project/.deploy/${release}.tar.gz`);
}
execFileSync(process.execPath, ['test/tools/ensure-phpunit.mjs'], { cwd: root, stdio: 'inherit' });
execFileSync('docker', ['build', '-q', '-t', 'wahlassistent-server', root], { stdio: 'inherit' });
execFileSync('docker', ['run', '--rm', '--network', 'none', '-e', 'WAHL_DEPLOY_HTTP_TEST=1', ...archiveOptions, '--mount', `type=bind,source=${root},target=/project,readonly`,
  '-w', '/project', 'wahlassistent-server', 'php', 'test/tools/phpunit.phar', '--configuration', 'test/phpunit.xml',
  '--do-not-cache-result', '--filter', 'DeploymentTest'], { stdio: 'inherit' });
