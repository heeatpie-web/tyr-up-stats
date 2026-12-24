// What's new after an update: node tests/changelog.test.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), { pathToFileURL } = require('node:url'), ROOT = path.join(__dirname, '..');
(async () => {
  const { CHANGELOG, newsSince } = await import(pathToFileURL(path.join(ROOT, 'tyr_tracker/web/changelog.js')));
  const version = require('../package.json').version, versions = CHANGELOG.map(e => e.version);
  assert.equal(versions[0], version, 'the newest entry is this version: write one before a release');
  assert.match(fs.readFileSync(path.join(ROOT, 'tyr_tracker/__init__.py'), 'utf8'), new RegExp(`"${version.replaceAll('.', '\\.')}"`), 'both version numbers agree');
  assert.ok(CHANGELOG.every(e => e.title && e.groups.length && e.groups.every(([head, items]) => head && items.length)));
  const list = ['0.10.0', '0.9.1', '0.9.0'].map(version => ({ version })), seen = v => newsSince(v, list).map(e => e.version);
  assert.deepEqual([seen('0.9.0'), seen('0.10.0'), seen(''), seen('0.8.7')], [['0.10.0', '0.9.1'], [], ['0.10.0', '0.9.1', '0.9.0'], ['0.10.0', '0.9.1', '0.9.0']]);
  console.log('changelog ok');
})().catch(e => { console.error(e); process.exit(1); });
