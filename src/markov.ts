const decoder = new TextDecoder();
const MAX_WORDS = 32;
const MAX_TEXT_LENGTH = 4096;
export const MODEL_MAGIC = 0x324b524d; // "MRK2", little-endian
export const HEADER_SIZE = 20;

export function tokenize(text: string): string[] {
  const words = text.normalize('NFC').toLowerCase()
    .replace(/https?:\/\/\S+|www\.\S+|@[\p{L}\p{N}_]+/giu, ' ')
    .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  return words.filter(word => word.length <= MAX_TEXT_LENGTH);
}

export function parseMarkovAddress(text: string, username?: string): string | null {
  if (/^\s*\//u.test(text)) return null;
  const prefix = /^\s*какома(?![\p{L}\p{M}\p{N}_])/iu.exec(text);
  const prompt = prefix ? text.slice(prefix[0].length).replace(/^(?:\s|(?!@)\p{P})+/u, '').trimEnd() : text;
  const ownName = username?.replace(/^@/, '').toLowerCase();
  if (ownName) {
    for (const match of prompt.matchAll(/(?<![\p{L}\p{M}\p{N}_@./+\-])@([a-z\d_]+)(?![\p{L}\p{M}\p{N}_])/giu)) {
      if (match[1].toLowerCase() !== ownName) continue;
      const before = prompt.slice(0, match.index).trim();
      const after = prompt.slice(match.index + match[0].length).replace(/^[\s\p{P}]+/u, '').trimEnd();
      return [before, after].filter(Boolean).join(' ');
    }
  }
  return prefix ? prompt : null;
}

// Sections: header, word offsets, contexts (last ID, previous ID, first edge),
// edges (next word ID, cumulative frequency), UTF-8 dictionary. ID 0 marks
// both message boundaries. Binary searches touch only the rows a reply uses.
export class MarkovModel {
  private readonly data: DataView;
  private readonly dictionary: Uint8Array;
  private readonly wordCount: number;
  private readonly contextCount: number;
  private readonly edgeCount: number;
  private readonly contexts: number;
  private readonly edges: number;

  constructor(bytes: ArrayBuffer) {
    this.data = new DataView(bytes);
    if (bytes.byteLength < HEADER_SIZE || this.uint(0) !== MODEL_MAGIC) throw new Error('Invalid Markov model');
    this.wordCount = this.uint(4);
    this.contextCount = this.uint(8);
    this.edgeCount = this.uint(12);
    this.contexts = HEADER_SIZE + (this.wordCount + 1) * 4;
    this.edges = this.contexts + this.contextCount * 12;
    const dictionaryOffset = this.edges + this.edgeCount * 8;
    if (!this.wordCount || !this.contextCount || !this.edgeCount || dictionaryOffset + this.uint(16) !== bytes.byteLength) {
      throw new Error('Invalid Markov model sections');
    }
    this.dictionary = new Uint8Array(bytes, dictionaryOffset);
  }

  private uint(offset: number): number {
    return this.data.getUint32(offset, true);
  }

  private word(id: number): string {
    const at = HEADER_SIZE + id * 4;
    return decoder.decode(this.dictionary.subarray(this.uint(at), this.uint(at + 4)));
  }

  private wordId(word: string): number {
    let low = 1, high = this.wordCount;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = this.word(mid);
      if (candidate === word) return mid;
      if (candidate < word) low = mid + 1;
      else high = mid;
    }
    return 0;
  }

  private lowerContext(last: number, previous: number): number {
    let low = 0, high = this.contextCount;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const at = this.contexts + mid * 12;
      const lastId = this.uint(at);
      if (lastId < last || (lastId === last && this.uint(at + 4) < previous)) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  private context(last: number, previous: number): number {
    const index = this.lowerContext(last, previous);
    const at = this.contexts + index * 12;
    return index < this.contextCount && this.uint(at) === last && this.uint(at + 4) === previous ? index : -1;
  }

  private nextWord(context: number, random: () => number): number {
    const row = this.contexts + context * 12;
    let low = this.uint(row + 8);
    const end = context + 1 < this.contextCount ? this.uint(row + 20) : this.edgeCount;
    let high = end - 1;
    const ticket = Math.floor(random() * this.uint(this.edges + high * 8 + 4));
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (ticket < this.uint(this.edges + mid * 8 + 4)) high = mid;
      else low = mid + 1;
    }
    return this.uint(this.edges + low * 8);
  }

  generate(prompt: string, random = Math.random): string | null {
    const ids = tokenize(prompt).slice(-64).map(word => this.wordId(word));
    const output: string[] = [];
    let last = 0, context = 0;
    for (let i = ids.length - 1; i >= 1; i--) {
      if (!ids[i] || !ids[i - 1]) continue;
      const pair = this.context(ids[i], ids[i - 1]);
      if (pair < 0) continue;
      const previousWord = this.word(ids[i - 1]), lastWord = this.word(ids[i]);
      if (previousWord.length + lastWord.length + 1 > MAX_TEXT_LENGTH) continue;
      context = pair;
      last = ids[i];
      output.push(previousWord, lastWord);
      break;
    }
    if (!output.length) {
      const known = ids.reverse().find(id => id !== 0);
      if (known) {
        const start = this.lowerContext(known, 0);
        const end = this.lowerContext(known + 1, 0);
        context = start + Math.floor(random() * (end - start));
        last = known;
        output.push(this.word(known));
      }
    }
    let length = output.join(' ').length;
    while (context >= 0 && output.length < MAX_WORDS) {
      const next = this.nextWord(context, random);
      if (!next) break;
      const word = this.word(next);
      length += word.length + (output.length ? 1 : 0);
      if (length > MAX_TEXT_LENGTH) break;
      output.push(word);
      context = this.context(next, last);
      last = next;
    }
    return output.length ? output.join(' ') : null;
  }
}

let deployedModel: MarkovModel | undefined;

export function setMarkovModel(bytes: ArrayBuffer): void {
  deployedModel = bytes.byteLength ? new MarkovModel(bytes) : undefined;
}

export function generateMarkovReply(prompt: string): string | null {
  return deployedModel?.generate(prompt) ?? null;
}
