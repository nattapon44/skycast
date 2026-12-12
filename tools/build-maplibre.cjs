// Regenerate from the extracted official maplibre-gl@6.8.0 npm tarball.
// Usage: node tools/build-maplibre.cjs path/to/package (esbuild 0.28.2 on PATH).
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const pkg = path.resolve(process.argv[2]);
const dist = path.join(pkg, 'dist');
const output = path.join(__dirname, '../vendor/maplibre-6.8.0');
const hashes = {
  'maplibre-gl.mjs':'sANZKnY0ZE4LbE8uoqWKxetgDjrxvBP5ht5UIbVMnn4=',
  'maplibre-gl-worker.mjs':'SZicxfHguFIUY9c1w4opS59wwvlZ1qCS2kIt6aTiPro=',
  'maplibre-gl-shared.mjs':'gSMfrIcq0FxAYT1uoH6Gb22PgYqaWSLIEL8DZNRh4wE=',
  'maplibre-gl.css':'ji27qzEtxXZW+7dun6UwjHXJ18e6WAin1VvNtkzIE/o='
};
for (const [file, hash] of Object.entries(hashes)) {
  if (createHash('sha256').update(fs.readFileSync(path.join(dist,file))).digest('base64') !== hash)
    throw new Error('Unexpected MapLibre input: '+file);
}
function bundle(file, extra=[]) {
  return execFileSync(process.env.ESBUILD_BINARY || 'esbuild', [file,'--bundle','--minify','--format=iife',
    '--target=es2022','--define:import.meta.url=""',...extra],{cwd:dist,encoding:'utf8',maxBuffer:8*1024*1024});
}
fs.mkdirSync(output,{recursive:true});
const main = bundle('maplibre-gl.mjs',['--global-name=skycastMapLibre']);
const worker = bundle('maplibre-gl-worker.mjs');
// MapLibre 6.8 selects its classic-worker path for a URL ending in .cjs.
// Both origins use the bundled worker, with no cross-origin module imports.
const configure = `
(() => {
  const url = URL.createObjectURL(new Blob([${JSON.stringify(worker)}], {type:'text/javascript'}));
  skycastMapLibre.setWorkerUrl(url+'#.cjs');
  addEventListener('pagehide', event => { if (!event.persisted) URL.revokeObjectURL(url); });
})();
`;
fs.writeFileSync(path.join(output,'maplibre-gl.js'),main+configure);
fs.copyFileSync(path.join(dist,'maplibre-gl.css'),path.join(output,'maplibre-gl.css'));
fs.copyFileSync(path.join(pkg,'LICENSE.txt'),path.join(output,'LICENSE.txt'));
