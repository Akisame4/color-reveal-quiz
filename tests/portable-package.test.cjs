const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('dist/app.js');
const catalog = JSON.parse(read('dist/candidates.json'));

test('all 1364 catalog images are bundled with their exact original bytes', () => {
  const context = {window: {}};
  vm.runInNewContext(read('dist/bundle-data.js'), context);
  const bundle = context.window.COLOR_REVEAL_PACKAGE;
  assert.equal(bundle.candidates.length, 1364);
  assert.equal(JSON.stringify(bundle.candidates), JSON.stringify(catalog));
  assert.equal(Object.keys(bundle.assets).length, catalog.length);
  for (const item of catalog) {
    const embedded = bundle.assets[item.asset];
    assert(embedded.startsWith('data:image/png;base64,'), item.id);
    assert.deepEqual(Buffer.from(embedded.split(',')[1], 'base64'), fs.readFileSync(path.join(root, 'dist', item.asset)), item.id);
  }
});

test('message targets support file mode while retaining strict origins for HTTP', () => {
  const targetLine = source.split('\n').find(line => line.startsWith('const messageTargetOrigin='));
  const sender = source.slice(source.indexOf('function sendAudience('), source.indexOf('function publishStage('));
  for (const [protocol, origin, expected] of [['file:', 'null', '*'], ['https:', 'https://quiz.example', 'https://quiz.example']]) {
    const calls = [];
    const context = {location: {protocol, origin}, audienceWindow: {closed: false, postMessage: (...args) => calls.push(args)}};
    vm.createContext(context);
    vm.runInContext(targetLine + '\n' + sender, context);
    context.sendAudience({type: 'test'});
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], expected);
  }
  assert(source.includes('event.origin!==location.origin||event.source!==audienceWindow'));
  assert(read('dist/audience.js').includes('event.origin!==allowedOrigin||event.source!==window.opener'));
});

test('the actual playlist importer accepts the included 50-question example', async () => {
  const messages = [];
  const context = {
    state: {candidates: catalog, playlist: [], playlistIndex: -1}, Uint8Array,
    atob: value => Buffer.from(value, 'base64').toString('binary'),
    rememberQueueChange() {}, renderQueue() {}, note: message => messages.push(message),
    queueRevision: 0, queueSavedRevision: 0, queueSaveOrigin: 'empty'
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function decodeBytes('), source.indexOf('function downloadQueue(')), context);
  vm.runInContext(source.slice(source.indexOf('async function importQueue('), source.indexOf('function downloadProject(')), context);
  await context.importQueue({text: async () => read('examples/おすすめ50問_出題リスト.json')});
  assert.equal(context.state.playlist.length, 50, messages.at(-1));
  assert.equal(new Set(context.state.playlist.map(item => item.activeId)).size, 50);
  for (const item of context.state.playlist) {
    const png = fs.readFileSync(path.join(root, 'dist', item.image));
    assert.equal(item.width, png.readUInt32BE(16));
    assert.equal(item.height, png.readUInt32BE(20));
    assert.equal(item.labels.length, item.width * item.height);
  }
});

test('the offline entry loads its bundle before app startup', () => {
  const html = read('dist/index.html');
  assert(html.indexOf('src="bundle-data.js"') < html.indexOf('src="app.js'));
  assert(read('START.html').includes('url=dist/index.html'));
  assert(source.includes('image.src=window.COLOR_REVEAL_PACKAGE?.assets?.[src]||src;'));
});
