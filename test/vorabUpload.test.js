import test from 'node:test';
import assert from 'node:assert/strict';
import { createVorabUpload } from '../src/erfassungsplatz/vorabUpload.js';

const werkstatt = ({ scheitert = new Set() } = {}) => {
  const gesendet = [];
  const put = async (key, bild) => {
    gesendet.push(key);
    if (scheitert.has(key)) { scheitert.delete(key); throw new Error('Netz weg'); }
    return bild;
  };
  return { gesendet, upload: createVorabUpload({ put, hash: async bild => `h-${bild}` }) };
};
const ruhe = () => new Promise(resolve => setTimeout(resolve, 0));

test('ein vorab hochgeladener Beleg wird beim Senden nicht noch einmal geschickt', async () => {
  const { gesendet, upload } = werkstatt();
  upload.vorab('a');
  upload.vorab('a');
  await ruhe();
  await upload.sicherstellen('h-a', 'a');
  await upload.sicherstellen('h-b', 'b');
  assert.deepEqual(gesendet, ['h-a', 'h-b']);
});

test('scheitert der Upload im Hintergrund, holt das Senden ihn nach', async () => {
  const { gesendet, upload } = werkstatt({ scheitert: new Set(['h-a']) });
  upload.vorab('a');
  await ruhe();
  await upload.sicherstellen('h-a', 'a');
  assert.deepEqual(gesendet, ['h-a', 'h-a']);
});

test('scheitert auch das Nachladen, erfaehrt es das Senden', async () => {
  const { upload } = werkstatt({ scheitert: new Set(['h-c']) });
  await assert.rejects(upload.sicherstellen('h-c', 'c'), /Netz weg/);
});
