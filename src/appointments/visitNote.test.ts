import { describe, expect, it } from 'vitest';
import { composeNote, hasBlock, noteBlock } from './visitNote';

describe('composeNote', () => {
  it('adds the block after what is there, or alone', () => {
    expect(composeNote('', '', 'Bring card')).toBe('Follow up: Bring card');
    expect(composeNote('Reason: blurry\r\nPayment: Cash', undefined, 'Bring card')).toBe('Reason: blurry\nPayment: Cash\nFollow up: Bring card');
    expect(composeNote('Typed by us\n', '', 'x')).toBe('Typed by us\nFollow up: x');
  });

  it('replaces our old block where it stands, multi-line too', () => {
    expect(composeNote('A\nFollow up: old one  \nsecond\nB', 'old one\r\nsecond', 'new\nlines')).toBe('A\nFollow up: new\nlines\nB');
    expect(composeNote('A\nFollow up: abc\ndef', 'abc\ndef', 'abc')).toBe('A\nFollow up: abc'); // shortened
    expect(composeNote('A\nFollow up: abc', 'abc', 'abc\ndef')).toBe('A\nFollow up: abc\ndef'); // lengthened
  });

  it('keeps a block somebody edited and appends the new one', () => {
    expect(composeNote('Follow up: old (called)', 'old', 'new')).toBe('Follow up: old (called)\nFollow up: new');
  });

  it('removes our block for a blank note, or does nothing', () => {
    expect(composeNote('A\nFollow up: old\nB', 'old', '')).toBe('A\nB');
    expect(composeNote('A\nFollow up: old', 'old', null)).toBe('A');
    expect(composeNote('Follow up: old', 'old', '  ')).toBe('');
    expect(composeNote('A\nsomething else  ', 'old', '')).toBe('A\nsomething else  ');
  });

  it('changes nothing when the new block is there already', () => {
    expect(composeNote('A\nFollow up: new\nB', 'old', 'new')).toBe('A\nFollow up: new\nB');
    expect(composeNote('Follow up: abc\ndef', 'abc', 'abc\ndef')).toBe('Follow up: abc\ndef');
    expect(hasBlock('A\r\nFollow up: new ', noteBlock('new'))).toBe(true);
    expect(hasBlock('Follow up: newer', noteBlock('new'))).toBe(false);
  });
});
