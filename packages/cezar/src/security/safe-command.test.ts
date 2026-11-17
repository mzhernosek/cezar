import { describe, expect, it } from 'vitest';
import {
  assertSafeArgv,
  gitArgvWithRef,
  isSafeCommandArg,
  isSafeCommandPath,
  isSafeCommandRef,
} from './safe-command.ts';

describe('SEC-701 safe command paths', () => {
  it('accepts ordinary paths and refs as argv operands', () => {
    expect(isSafeCommandArg('ai/SEC-701')).toBe(true);
    expect(isSafeCommandPath('packages/cezar/src/security/roles.ts')).toBe(true);
    expect(isSafeCommandPath('/tmp/worktree')).toBe(true);
    expect(isSafeCommandRef('develop')).toBe(true);
    expect(isSafeCommandRef('cez/abcd1234')).toBe(true);
  });

  it('rejects option-like, empty and control-character values', () => {
    expect(isSafeCommandArg('')).toBe(false);
    expect(isSafeCommandArg('-f')).toBe(false);
    expect(isSafeCommandArg('--output=/tmp/x')).toBe(false);
    expect(isSafeCommandArg('a\nb')).toBe(false);
    expect(isSafeCommandArg('a\0b')).toBe(false);
    expect(isSafeCommandRef('--upload-pack=evil')).toBe(false);
  });

  it('assertSafeArgv fails closed on NUL/newlines while allowing flag slots', () => {
    expect(assertSafeArgv(['git', 'diff', '--stat', 'develop'])).toEqual({
      ok: true,
      args: ['git', 'diff', '--stat', 'develop'],
    });
    expect(assertSafeArgv(['git', 'diff', 'a\nb']).ok).toBe(false);
  });

  it('gitArgvWithRef refuses option injection on the ref operand', () => {
    expect(gitArgvWithRef(['rev-parse', '--verify'], 'abc123')).toEqual({
      ok: true,
      args: ['rev-parse', '--verify', 'abc123'],
    });
    expect(gitArgvWithRef(['diff'], '--output=/tmp/pwned').ok).toBe(false);
  });
});
