const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../dist/app.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));

function fixture(colorCount = 3) {
  const elements = new Map();
  const messages = [];
  class Element {
    constructor() { this.children = []; this.attributes = {}; this.style = {}; this.textContent = ''; this.hidden = false; this.disabled = false; }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children = []; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, callback) { this[name] = callback; }
    focus() { this.focused = true; }
  }
  const $ = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const pixels = new Uint8ClampedArray(colorCount * 4);
  const groups = Array.from({length: colorCount}, (_, i) => ({rgb: [20 + i, 70 + i, 100 + i], count: 1}));
  groups.forEach((group, i) => pixels.set([...group.rgb, 255], i * 4));
  const state = {
    pixels: {width: colorCount, height: 1, data: pixels}, labels: Uint8Array.from(groups.map((_, i) => i)), groups,
    revealedTrial: new Set(), revealedStage: new Set(), history: [], stagePhase: 'palette', answerVisible: false,
    navigating: false, busy: false, playlist: [], playlistIndex: -1, questionKind: 'emoji'
  };
  const makeContext = () => ({
    output: null,
    createImageData: (width, height) => ({data: new Uint8ClampedArray(width * height * 4)}),
    clearRect() { this.output = null; },
    putImageData(image) { this.output = image.data.slice(); }
  });
  const stageCtx = makeContext(), trialCtx = makeContext();
  const stageCanvas = {width: colorCount, height: 1, toDataURL: () => 'PUBLIC_IMAGE'};
  const trialCanvas = {width: colorCount, height: 1, toDataURL: () => 'PRIVATE_IMAGE'};
  $('answerInput').value = 'テスト問題';
  $('stageQuestion').textContent = '何の絵文字でしょう？';
  const context = {
    $, state, stageCanvas, trialCanvas, stageCtx, trialCtx,
    document: {createElement: () => new Element()},
    hex: rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join(''),
    sendAudience: message => messages.push(message), usesTwemoji: () => true, scrollTo() {}
  };
  vm.createContext(context);
  vm.runInContext(section('function renderReveal(', 'function renderSetupPalette('), context);
  vm.runInContext(section('function formatShare(', 'function sendAudience('), context);
  vm.runInContext(section('function publishStage(', 'function monitorAudienceWindow('), context);
  vm.runInContext(section('function beginStage(', 'function renderAll('), context);
  vm.runInContext(section('$("trialRevealBtn").addEventListener', '$("undoBtn").addEventListener'), context);
  vm.runInContext(source.split('\n').find(line => line.startsWith('$("resetBtn").addEventListener')), context);
  return {$, state, context, messages, stageCtx, trialCtx};
}

for (const count of [2, 3, 8, 12]) {
  test(`${count} colors: private toggles never change or publish the live question`, () => {
    const f = fixture(count);
    f.context.renderStage();
    const initialMessages = f.messages.length;
    const publicPixels = f.stageCtx.output.slice();
    const chip = f.$('trialPalette').children[0];
    chip.onclick();
    assert.equal(f.state.revealedTrial.size, 1);
    assert.equal(f.$('trialPalette').children[0].attributes['aria-pressed'], 'true');
    assert.equal(f.$('trialPalette').children[0].focused, true);
    f.$('trialRevealBtn').click();
    assert.equal(f.state.revealedTrial.size, count);
    assert.deepEqual(f.trialCtx.output, f.state.pixels.data);
    assert.deepEqual(f.stageCtx.output, publicPixels);
    assert.equal(f.messages.length, initialMessages);
    assert.equal(f.state.revealedStage.size, 0);
    assert.equal(f.state.stagePhase, 'palette');
    assert.equal(f.state.answerVisible, false);
    assert.equal(f.$('answerBtn').disabled, true);
    f.context.publishStage(); // Reconnecting an audience must use the public canvas.
    assert.equal(f.messages.at(-1).frame.image, 'PUBLIC_IMAGE');
    assert.equal(f.messages.at(-1).frame.answer, '');
    assert.equal(f.messages.at(-1).frame.showShares, false);
    assert(f.messages.at(-1).frame.palette.every(color => !color.revealed));
    f.$('trialResetBtn').click();
    assert.equal(f.state.revealedTrial.size, 0);
    assert.equal(f.messages.length, initialMessages + 1);
  });
}

test('private reset preserves a partially revealed live question and its undo history', () => {
  const f = fixture();
  f.state.stagePhase = 'shares';
  f.context.renderStage();
  f.$('stagePalette').children[1].onclick();
  const publicPixels = f.stageCtx.output.slice();
  const publicMessages = f.messages.length;
  f.$('trialRevealBtn').click();
  f.$('trialResetBtn').click();
  assert.deepEqual(f.stageCtx.output, publicPixels);
  assert.equal(f.state.revealedStage.has(1), true);
  assert.equal(f.state.history.length, 1);
  assert.equal(f.state.history[0], 1);
  assert.equal(f.messages.length, publicMessages);
  assert.equal(f.$('answerBtn').disabled, true);
});

test('starting a question and resetting it clear the private trial', () => {
  const f = fixture();
  f.context.renderTrial();
  f.$('trialRevealBtn').click();
  f.context.beginStage();
  assert.equal(f.state.revealedTrial.size, 0);
  f.$('trialRevealBtn').click();
  f.$('resetBtn').click();
  assert.equal(f.state.revealedTrial.size, 0);
  assert.equal(f.state.revealedStage.size, 0);
  assert.equal(f.state.stagePhase, 'palette');
});

test('trial controls cannot change state while a question is loading', () => {
  const f = fixture();
  f.context.renderTrial();
  const staleChip = f.$('trialPalette').children[0];
  f.state.navigating = true;
  f.context.renderTrial();
  assert(f.$('trialPalette').children.every(chip => chip.disabled));
  staleChip.onclick();
  f.$('trialRevealBtn').click();
  assert.equal(f.state.revealedTrial.size, 0);
});
