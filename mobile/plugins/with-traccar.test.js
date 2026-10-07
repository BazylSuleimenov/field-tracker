// node --test plugins/with-traccar.test.js
const test = require('node:test');
const assert = require('node:assert');
const { addKotlinFlag } = require('./with-traccar');

test('добавляет флаг Kotlin один раз', () => {
  const src = "allprojects {\n  repositories { google() }\n}\n";
  const once = addKotlinFlag(src);
  assert.match(once, /-Xskip-metadata-version-check/);
  assert.strictEqual(addKotlinFlag(once), once);
});
