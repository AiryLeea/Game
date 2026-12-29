'use strict';

// This command does not start the game, a server, or a browser.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');

function check(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) count += check(file);
    else if (/\.(cjs|mjs|js)$/.test(file)) {
      new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file });
      count++;
    }
  }
  return count;
}
const root = path.resolve(__dirname, '..');
const rules = require('../src/03-weapon-rules.js');
const sheet = rules.readBalance(JSON.parse(fs.readFileSync(path.join(root, 'balance.json'), 'utf8')));
if (!sheet || sheet.revision < 1) throw new Error('Invalid balance.json revision or incomplete weapon table');
const tests = check(__dirname);
check(path.join(root, 'scripts'));
for (const file of ['net-config.js', 'sw.js']) new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), {filename:file});
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
for (const file of [...manifest.icons.map(icon => icon.src), 'assets/vendor/three.js', 'assets/wasm/blockcraft_wasm.wasm']) {
  if (!fs.statSync(path.join(root, file)).isFile()) throw Error('Missing ' + file);
}
const sources = check(path.join(root, 'src'));
new vm.Script(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), { filename: 'server.js' });

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  // Check file-safe classic audio assets exist and stay syntax-valid (HTTP loads them lazily).
  const localAssets = [...html.matchAll(/assets\/audio\/[a-z0-9_-]+\.js/gi)].map((m) => m[0])
    .filter((v, i, a) => a.indexOf(v) === i);
  const assetScripts = localAssets.map((file) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    new vm.Script(source, { filename: file });
    return source;
  });
if (!localAssets.includes('assets/audio/weapon-samples.js')) throw new Error('Missing file-safe weapon sample asset');
if (html.indexOf('assets/audio/weapon-samples.js') > html.indexOf('const SOURCES')) {
  throw new Error('Weapon sample asset must load before the classic source loader');
}
const list = /const SOURCES\s*=\s*\[([\s\S]*?)\]/.exec(html);
if (!list) throw new Error('Missing classic-script loader SOURCES');
const ordered = [...list[1].matchAll(/['"]([^'"]+\.js)['"]/g)].map((m) => m[1]);
if (ordered.length !== sources || new Set(ordered).size !== sources) {
  throw new Error('Loader must include every source script exactly once');
}
// These are load-time dependencies, not just a naming convention. Runtime
// hooks must exist before seed/settings initialization; gameplay globals must
// exist before their feature bridges. This is a static check: no code runs.
const dependencies = [
  ['04-runtime.js', '00-core.js'], ['00-core.js', '05-settings.js'],
  ['03-weapon-rules.js', '05-settings.js'], ['03-weapon-rules.js', '15-modes.js'],
  ['10-textures.js', '20-world.js'], ['20-world.js', '15-modes.js'],
  ['20-world.js', '22-physics.js'], ['22-physics.js', '40-characters.js'],
  ['44-dragon-rules.js', '45-dragons.js'], ['45-dragons.js', '46-riding.js'], ['50-player.js', '52-jetpack.js'],
  ['52-jetpack.js', '53-ground-marker.js'], ['53-ground-marker.js', '55-building.js'],
  ['50-player.js', '58-killcam.js'], ['60-combat.js', '62-combat-fx.js'],
  ['62-combat-fx.js', '63-player-feedback.js'],
  ['85-scoreboard.js', '86-hud.js'], ['86-hud.js', '87-minimap.js'],
  ['05-settings.js', '88-menu.js'], ['80-input.js', '88-menu.js'], ['80-input.js', '82-touch.js'], ['55-building.js', '82-touch.js'], ['87-minimap.js', '88-menu.js'], ['88-menu.js', '89-ui-system.js'], ['20-world.js', '21-structures.js'], ['90-net.js', '91-room.js'], ['60-combat.js', '64-feedback-vfx.js'], ['30-meshing.js', '41-graphics.js'], ['40-characters.js', '41-graphics.js'],
  ['91-room.js', '91d-direct.js'], ['91d-direct.js', '93a-direct-check.js'],
  ['90-net.js', '92-sync.js'], ['91-room.js', '92a-live-balance.js'], ['90-net.js', '94-audio.js']
];
for (const [dependency, file] of dependencies) {
  if (ordered.indexOf(dependency) < 0 || ordered.indexOf(file) <= ordered.indexOf(dependency)) {
    throw new Error(`Classic loader must load ${dependency} before ${file}`);
  }
}
if (ordered.at(-1) !== '99-boot.js') throw new Error('Boot must be the final classic script');
// Catch collisions across the shared global lexical scope, without executing it.
new vm.Script([...assetScripts, ...ordered.map((file) => fs.readFileSync(path.join(root, 'src', file), 'utf8'))].join('\n'),
  { filename: 'ordered-classic-scripts.js' });

let inline = 0;
for (const [, attrs, text] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  if (!text.trim()) continue;
  if (/type\s*=\s*['"]importmap['"]/i.test(attrs)) { JSON.parse(text); continue; }
  if (/type\s*=\s*['"]module['"]/i.test(attrs)) {
    const result = spawnSync(process.execPath, ['--check', '--input-type=module'],
      { input: text, encoding: 'utf8', timeout: 10_000 });
    if (result.error || result.status !== 0) throw new Error(`index.html module\n${result.error || result.stderr}`);
  } else new vm.Script(text, { filename: 'index.html inline script' });
  inline++;
}
console.log(`Syntax OK: ${sources} game scripts, ${assetScripts.length} asset script, server, ${inline} inline scripts, shared scope, and ${tests} test files`);
