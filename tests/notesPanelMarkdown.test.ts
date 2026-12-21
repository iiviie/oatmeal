import { describe, expect, it } from 'vitest';
import { toggleCheckboxLine } from '../src/components/NotesPanel';

describe('toggleCheckboxLine', () => {
  it('toggles only the requested line when items repeat', () => {
    const md = '- [ ] same\n- [ ] same\n* [X] done';
    expect(toggleCheckboxLine(md, 1)).toBe('- [ ] same\n- [x] same\n* [X] done');
    expect(toggleCheckboxLine(md, 2)).toBe('- [ ] same\n- [ ] same\n* [ ] done');
  });

  it('keeps CRLF endings and ignores other lines', () => {
    expect(toggleCheckboxLine('a\r\n  + [ ] b\r\n', 1)).toBe('a\r\n  + [x] b\r\n');
    expect(toggleCheckboxLine('plain', 0)).toBeNull();
    expect(toggleCheckboxLine('plain', 9)).toBeNull();
  });
});
