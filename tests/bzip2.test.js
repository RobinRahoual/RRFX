/* Windows n'a pas bzip2 : tar.exe ne sait pas ouvrir un .tar.bz2 (modèles de sherpa-onnx). */
const { test } = require('node:test');
const assert = require('node:assert');
const B = require('../plugin/js/bzip2.js');
const fx = require('./bzip2.fixtures.json');
const bytes = b64 => new Uint8Array(Buffer.from(b64, 'base64'));

test('bzip2: runs, random bytes and the 4-identical-bytes rule come back unchanged', () => {
  assert.deepStrictEqual(Buffer.from(B.bunzip2(bytes(fx.bz2))), Buffer.from(fx.raw, 'base64'));
});

test('bzip2: truncated or damaged input is an error, not a hang', () => {
  const z = bytes(fx.bz2);
  assert.throws(() => B.bunzip2(z.subarray(0, 20)), /bzip2/);
  assert.throws(() => B.bunzip2(new Uint8Array([1, 2, 3, 4, 5])), /en-tête invalide/);
  const bad = z.slice(); bad[10] ^= 0xff;
  assert.throws(() => B.bunzip2(bad), /bzip2/);
  assert.throws(() => B.bunzip2(bytes(fx.bz2), 100), /trop gros/);
});

test('tar.bz2: files and folders, accents in names, and a path escaping the folder is refused', () => {
  const files = B.untar(B.bunzip2(bytes(fx.tarbz2)));
  assert.deepStrictEqual(files.map(f => [f.name, f.dir]), [['modele', true], ['modele/model.onnx', false], ['modele/accent é.txt', false]]);
  assert.deepStrictEqual(Buffer.from(files[1].data), Buffer.from(fx.raw, 'base64'));
  assert.strictEqual(Buffer.from(files[2].data).toString(), 'bonjour');
  assert.throws(() => B.untar(B.bunzip2(bytes(fx.evil))), /chemin refusé/);
});
