/* Blockcraft PvP — Build single game bundle + precompressed .zst/.br/.gz sidecars.
   Run: node scripts/build-dist.cjs
   Zero external dependencies (uses Node 24 built-in zlib and vm). */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const withExtension = args.includes('--private');
const versions = args.filter(arg => arg !== '--private');
if (versions.length > 1) throw Error('Usage: npm run build -- [YYYYMMDD-N] [--private]');
const DIST = path.join(ROOT, withExtension ? 'private/site' : 'dist');
if (withExtension && !fs.existsSync(path.join(ROOT, 'private/index.js'))) {
  throw Error('Missing private/index.js');
}
if (withExtension && fs.lstatSync(path.dirname(DIST)).isSymbolicLink()) {
  throw Error('Expected a local private directory');
}
const template = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const version = /const ASSET_VER = '(.*?)'/.exec(template);
if (!version) throw Error('Missing ASSET_VER in index.html');
const ver = versions[0] ?? version[1];
if (!/^\d{8}-\d{1,8}$/.test(ver)) throw Error('Expected YYYYMMDD-N (1-8 digits)');
const html = template.replace(version[0], `const ASSET_VER = '${ver}'`)
  .replace('const production = false;', 'const production = true;')
  .replace('<!-- bundle-preload -->', `<link rel="preload" href="bundles/game.${ver}.js" as="fetch" crossorigin="anonymous" />`);
const worker = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').replace('__BUILD__', ver);
if (!html.includes('const production = true;') || !worker.includes(ver)) throw Error('Invalid release template');

const listMatch = /const SOURCES\s*=\s*\[([\s\S]*?)\]/.exec(html);
if (!listMatch) throw new Error('SOURCES not found in index.html');
const sources = [...listMatch[1].matchAll(/['"]([^'"]+\.js)['"]/g)].map((m) => m[1]);

if (withExtension) sources.splice(-1, 0, 'local-extension.js');

// Pack all classic scripts into a single transport file using an unambiguous boundary
// marker so the browser still injects each file as its own <script> evaluation unit.
// That preserves exact classic-script hoisting and TDZ semantics (e.g. `typeof netStatusPayload`
// before `90-net.js` runs) while delivering 1 HTTP request and full cross-file compression.
const BOUNDARY = '\n/*<<<BC_SCRIPT_CHUNK:';
const parts = sources.map((file) => {
  const source = withExtension && file === 'local-extension.js' ? 'private/index.js' : 'src/' + file;
  return fs.readFileSync(path.join(ROOT, source), 'utf8');
});

// Validate combined classic script parses cleanly in global lexical scope.
new vm.Script(parts.join('\n'), { filename: `game.${ver}.js` });

// Only stateless function declarations are replaceable. Their dependencies
// (including globals, DOM, listeners and wire layouts) are part of the shell
// fingerprint. An unclassified change always takes the cold launch path.
const roundFiles = {
  '15-modes.js': ['MODES_recordKill','MODES_clampScores','MODES_respawnPoint','MODES_buildArena'],
  '20-world.js': ['generateTerrain','makeVillage','buildHouse','growFlora'],
  '21-structures.js': ['buildBattleSites','structWatchtower','structCompound','structCitadel','STRUCT_buildArenaCover'],
  '22-physics.js': ['bmTryStepUp','bmMoveCritter','bmAxisMoveVoxels'],
  '49a-stance.js': ['roleCrawl','roleTryBlock','roleMoveForm','roleBeginStep','exoJet'],
  '50-player.js': ['playerStepMotion','playerGravity','playerJumpGravity','playerTryStep','updateAvatar','updateCamera'],
  '65-destruction.js': ['voxelCanBreak','fragTerrainCells'],
  '91a-room-simulation.js': ['roomFramePeriod','roomHeldRows','roomRememberRows','roomStoreFrame','roomChooseView'],
  '95-bots.js': ['think','choosePlan','turn','pickGoal','botStanceDecision'],
  '95e-forms.js': ['rolePoseCrawl','roleScrollTile']
};
const hash = raw => crypto.createHash('sha256').update(raw).digest('hex');
const resident=parts.slice(), methods=[], brain=[], names=[], terrain=[], styles={};
for (const [file, functions] of Object.entries(roundFiles)) {
  const i=sources.indexOf(file), bot=file==='95-bots.js', indent=bot?'  ':'';
  if (i<0) throw Error('Missing round source: '+file);
  for (const name of functions) {
    // Function boundaries must be unambiguous and independently parseable.
    const start='\n'+indent+'function '+name+'(';
    const a=resident[i].indexOf(start), end='\n'+indent+'}';
    const b=resident[i].indexOf(end,a+start.length);
    if (a<0 || b<0 || a!==resident[i].lastIndexOf(start)) throw Error('Invalid round export: '+name);
    const code=resident[i].slice(a+1,b+end.length);
    new vm.Script('('+code+')',{filename:file+':'+name});
    (bot?brain:methods).push(`${name}:${code}`);
    if (file.startsWith('20-') || file.startsWith('21-') || name==='MODES_buildArena')terrain.push(code);
    if (!bot) names.push(name);
    // A new call signature is not a drop-in replacement.
    resident[i]=resident[i].slice(0,a)+'\n'+code.slice(0,code.indexOf('{'))+'{}'+resident[i].slice(b+end.length);
  }
}
const deps=/const roundContext\s*=\s*\{([\w,\s]+)\}/.exec(parts[sources.indexOf('95-bots.js')]);
if(!deps)throw Error('Missing bot round context');
// Static style blocks only. Computed styles and DOM construction belong to
// the shell. Existing style nodes retain their original order in the cascade.
for(const file of ['89a-ui-remaster.js','95e-forms.js','96-match-end.js']){
  const i=sources.indexOf(file);
  resident[i]=resident[i].replace(/BC\.style\('([\w-]+)',\s*`([^`]*)`\);/g,(match,id,css)=>{
    if(css.includes('${') || css.includes('\\'))return match;
    styles[id]=css.replace(/\r\n/g,'\n');
    return `BC.style('${id}', '');`;
  });
}
const world=hash(terrain.join('\n').replace(/\r\n/g,'\n'));
const moduleCode=`export const world=${JSON.stringify(world)},styles=${JSON.stringify(styles)};\n`+
  `export const methods={${methods.join(',\n')}};\n`+
  `export function brain({${deps[1]}}){const api={${brain.join(',\n')}};\n`+
  `const {${roundFiles['95-bots.js'].join(',')}}=api;return api;}\n`;
new vm.Script(moduleCode.replace(/^export /gm,''),{filename:'round.js'});
const shared=['manifest.json','assets/vendor/three.js','assets/wasm/blockcraft_wasm.wasm',
  'assets/audio/weapon-samples.js','assets/audio/sfx-bank.js'];
const normalize=text=>text.replaceAll(ver,'<build>').replace(/\r\n/g,'\n');
const shell=hash(JSON.stringify([1,normalize(html),normalize(worker),
  sources,resident.map((part,i)=>hash(sources[i]==='91h-coordinator.js'?normalize(part):part.replace(/\r\n/g,'\n'))),
  shared.map(f=>fs.existsSync(path.join(ROOT,f))?hash(fs.readFileSync(path.join(ROOT,f))):null)]));
const meta={build:ver,shell,names,world,styles:Object.keys(styles),round:hash(moduleCode)};
const bundleCode = sources.map((file, i) => `${BOUNDARY}${file}>>>*/\n`+
  (i===0?`'use strict';window.BC_RELEASE=${JSON.stringify(meta)};\n`:'')+parts[i]).join('');

const bundleRel = `bundles/game.${ver}.js`;
const roundRel = `bundles/round.${ver}.js`;
const output = fs.mkdtempSync(path.join(path.dirname(DIST), '.build-'));
try {
  fs.mkdirSync(path.join(output, 'bundles'));
  const files = [...shared, 'balance.json', 'net-config.js', 'LICENSE',
    'assets/vendor/LICENSE.txt', 'assets/audio/CC0-1.0.txt', 'assets/audio/LICENCES.md',
    'assets/icons/apple-touch-icon-180.png', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png'];
  for (const file of files) {
    const dest = path.join(output, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), dest);
  }
  fs.writeFileSync(path.join(output, 'index.html'), html);
  fs.writeFileSync(path.join(output, 'sw.js'), worker);
  fs.writeFileSync(path.join(output, bundleRel), bundleCode);
  fs.writeFileSync(path.join(output, roundRel), moduleCode);
  compress(output);
  fs.writeFileSync(path.join(output, 'release.json'), JSON.stringify({
    build: ver, shell, round: meta.round, bytes: Buffer.byteLength(moduleCode),
    game: hash(bundleCode), gameBytes: Buffer.byteLength(bundleCode), html: hash(html)
  }));
  if (fs.existsSync(DIST)) {
    const dest = fs.lstatSync(DIST);
    if (!dest.isDirectory() || dest.isSymbolicLink()) throw Error('Invalid output directory: ' + DIST);
    fs.rmSync(DIST, { recursive: true });
  }
  fs.renameSync(output, DIST);
  console.log('Built ' + path.relative(ROOT, DIST) + ' ' + ver);
} finally {
  if (fs.existsSync(output)) fs.rmSync(output, { recursive: true });
}

function compress(output) {
  const targets = [
    'index.html',
    'sw.js',
    'manifest.json',
    bundleRel,
    roundRel,
    'assets/vendor/three.js',
    'assets/wasm/blockcraft_wasm.wasm',
    'assets/audio/weapon-samples.js',
    'assets/audio/sfx-bank.js'
  ];

  const hasZstd = typeof zlib.zstdCompressSync === 'function';
  for (const rel of targets) {
    const full = path.join(output, rel);
    if (!fs.existsSync(full)) continue;
    const raw = fs.readFileSync(full);
    const gz = zlib.gzipSync(raw, { level: 9 });
    const br = zlib.brotliCompressSync(raw, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: rel.endsWith('.wasm') || rel.startsWith('assets/audio/') ? 6 : 11,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length
      }
    });
    fs.writeFileSync(full + '.gz', gz);
    fs.writeFileSync(full + '.br', br);
    let zstLen = null;
    if (hasZstd) {
      const zst = zlib.zstdCompressSync(raw, {
        params: {
          [zlib.constants.ZSTD_c_compressionLevel]: rel.startsWith('assets/audio/') ? 9 : 19
        }
      });
      fs.writeFileSync(full + '.zst', zst);
      zstLen = zst.length;
    }
    const kb = (n) => (n / 1024).toFixed(1) + 'K';
    console.log(`${rel.padEnd(36)} raw=${kb(raw.length).padStart(7)}  gz=${kb(gz.length).padStart(6)}  br=${kb(br.length).padStart(6)}${zstLen ? '  zst=' + kb(zstLen).padStart(6) : ''}`);
  }
}
