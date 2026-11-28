import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { MarkovModel, parseMarkovAddress } from '../src/markov.js';

const compiler = fileURLToPath(new URL('../scripts/build-markov.mjs', import.meta.url));
const firstLongWord = 'я'.repeat(3000), secondLongWord = 'а'.repeat(3000);
let directory: string, output: string, model: MarkovModel;

before(() => {
  directory = mkdtempSync(join(tmpdir(), 'markov-test-'));
  const input = join(directory, 'chat.json');
  output = join(directory, 'model.bin');
  const messages = [
    'Про синего кота!', 'про синего кота', ['Про ', { type: 'bold', text: 'сине' }, 'го кита?'],
    'Мы видели синего пса', 'стоп', 'эх эх эх эх эх', firstLongWord + ' ' + secondLongWord,
  ].map(text => ({ type: 'message', text }));
  writeFileSync(input, JSON.stringify({ messages: [...messages, { type: 'service', text: 'служебное' }] }));
  execFileSync(process.execPath, [compiler, input, output], { stdio: 'pipe' });
  model = new MarkovModel(Uint8Array.from(readFileSync(output)).buffer);
});
after(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

test('Cyrillic address opens a prompt only as the first complete word', () => {
  assert.equal(parseMarkovAddress('  КаКоМа, как дома?'), 'как дома?');
  assert.equal(parseMarkovAddress('КАКОМА!'), '');
  assert.equal(parseMarkovAddress('какома—завтра'), 'завтра');
  for (const input of ['эту какома знают', 'какомами', 'какома_бот', 'kakoma, привет', 'как ома']) {
    assert.equal(parseMarkovAddress(input), null, input);
  }
});

test('an exact configured mention can appear anywhere in ordinary text', () => {
  const name = '@Our_Test_Bot';
  assert.equal(parseMarkovAddress('@OUR_TEST_BOT, доброе утро', name), 'доброе утро');
  assert.equal(parseMarkovAddress('Хочу, @our_test_bot, про утро!', name), 'Хочу, про утро!');
  assert.equal(parseMarkovAddress('Ну и как @our_test_bot?', name), 'Ну и как');
  assert.equal(parseMarkovAddress('какома, @our_test_bot, привет', name), 'привет');
  for (const input of ['почта@our_test_bot', '@our_test_bot2', '@our_test_bot_extra', '@other_bot', '/help@our_test_bot']) {
    assert.equal(parseMarkovAddress(input, name), null, input);
  }
  assert.equal(parseMarkovAddress('@our_test_bot'), null);
});

test('pair seeds use observed second-order counts, including rich-text fragments', () => {
  assert.equal(model.generate('а ПРО синего?', () => 0.65), 'про синего кота');
  assert.equal(model.generate('а ПРО синего?', () => 0.7), 'про синего кита');
  assert.equal(model.generate('видели синего?', () => 0), 'видели синего пса');
  assert.equal(model.generate('кот, а видели?', () => 0), 'видели синего пса');
});

test('unknown prompts and empty prompts use message starts, and END never crosses messages', () => {
  assert.equal(model.generate('', () => 0), 'про синего кота');
  assert.equal(model.generate('служебное @видели https://кот.рф', () => 0), 'про синего кота');
  assert.equal(model.generate('стоп', () => 0), 'стоп');
});

test('repeating transitions are capped, and even a seeded pair fits a Telegram message', () => {
  assert.equal(model.generate('эх эх', () => 0)?.split(' ').length, 32);
  assert.equal(model.generate(firstLongWord + ' ' + secondLongWord), secondLongWord);
  assert.equal(model.generate(firstLongWord), firstLongWord);
});

test('an unsupported or empty export cannot overwrite an existing model', () => {
  const original = readFileSync(output);
  for (const data of [{ chats: { list: [] } }, { messages: [{ type: 'message', text: '?!' }] }]) {
    const input = join(directory, 'invalid.json');
    writeFileSync(input, JSON.stringify(data));
    const result = spawnSync(process.execPath, [compiler, input, output]);
    assert.equal(result.status, 1);
    assert.deepEqual(readFileSync(output), original);
  }
});
