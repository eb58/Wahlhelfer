/**
 * Auf- und Abbau des Wegwerf-Stacks fuer den E2E-Test. Das erste Admin-Konto legt der Test im
 * ControlCenter an; der Wahlvorstand erfasst mit dem Link aus der E-Mail (abgelegt in /data/mails).
 */
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const compose = ['compose', '-f', fileURLToPath(new URL('compose.yaml', import.meta.url))];
const docker = args => execFileSync('docker', [...compose, ...args], { cwd: root, stdio: 'inherit' });

export const PASSWORT = 'Neues-Passwort-e2e';
export const KONTEN = { admin: 'e2e-admin' };
export const WAHLLOKAL = '12518';

export const setup = () => {
  execSync('npm run build', { cwd: root, stdio: 'inherit' });
  docker(['down', '-v']);
  // Das Image baut ein schlichtes docker build: Compose baut ueber "bake", und bake verweigerte den
  // Build-Kontext ausserhalb seines Arbeitsordners ("failed to execute bake").
  execFileSync('docker', ['build', '-q', '-t', 'wahlassistent-server', root], { stdio: 'inherit' });
  docker(['up', '-d', '--wait']);
};

/** Alle bisher "versendeten" Mails, wie der Server sie statt des Versands ablegt. */
export const readMails = () => execFileSync('docker', [...compose, 'exec', '-T', 'wahlassistent', 'sh', '-c', 'cat /data/mails/*'], { cwd: root, encoding: 'utf8' });

export const teardown = () => docker(['down', '-v']);
