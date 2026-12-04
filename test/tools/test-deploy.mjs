// Linux ist hier Teil des Tests: symbolische Links und atomarer rename wie beim Hoster.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
execFileSync(process.execPath, ['test/tools/ensure-phpunit.mjs'], { cwd: root, stdio: 'inherit' });
execFileSync('docker', ['build', '-q', '-t', 'wahlassistent-server', root], { stdio: 'inherit' });
execFileSync('docker', ['run', '--rm', '--network', 'none', '-e', 'WAHL_DEPLOY_HTTP_TEST=1', '--mount', `type=bind,source=${root},target=/project,readonly`,
  '-w', '/project', 'wahlassistent-server', 'php', 'test/tools/phpunit.phar', '--configuration', 'test/phpunit.xml',
  '--do-not-cache-result', '--filter', 'DeploymentTest'], { stdio: 'inherit' });
