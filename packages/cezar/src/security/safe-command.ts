/**
 * SEC-701 — safe command / path / ref arguments for argv (no shell).
 *
 * Spec §16: filenames and ref names are validated and passed as argv entries,
 * never concatenated into a shell string. Builds on `isSafeGitRef` (#431) and
 * rejects NUL, newlines and option-like leading dashes that turn into flag
 * injection when placed after a subcommand.
 */

import { isSafeGitRef } from '../git-refs.ts';

/** Characters that must never appear in an argv path/ref we construct. */
const UNSAFE_ARG_CHARS = /[\0\r\n]/;

/**
 * True when `value` is safe to pass as a single argv entry for a path, ref or
 * similar operand. Empty strings and leading `-` / `--` are refused.
 */
export function isSafeCommandArg(value: string): boolean {
  if (value.length === 0) return false;
  if (value.startsWith('-')) return false;
  if (UNSAFE_ARG_CHARS.test(value)) return false;
  return true;
}

/** Git refs must pass both the #431 option gate and the argv safety gate. */
export function isSafeCommandRef(ref: string): boolean {
  return isSafeGitRef(ref) && isSafeCommandArg(ref);
}

/**
 * Paths for Read/Write/diff operands. Absolute and relative are fine; option
 * shape and control characters are not. Does not resolve or touch the FS.
 */
export function isSafeCommandPath(path: string): boolean {
  return isSafeCommandArg(path);
}

export type ArgvDecision =
  | { ok: true; args: readonly string[] }
  | { ok: false; reason: string; index: number };

/** Validate every argv entry; fail closed on the first bad one. */
export function assertSafeArgv(args: readonly string[]): ArgvDecision {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    // Flags (`-f`, `--json`) are intentional after the binary; only operands
    // that look like options when a value was expected are the danger. Callers
    // that build `git <subcommand> <ref>` should pass refs through
    // `isSafeCommandRef` themselves. Here we refuse NUL/newlines in ANY slot.
    if (UNSAFE_ARG_CHARS.test(arg) || arg.length === 0) {
      return { ok: false, reason: 'argv entry is empty or contains a control character', index: i };
    }
  }
  return { ok: true, args };
}

/**
 * Build a git argv for a subcommand that takes a ref operand. The ref is the
 * last line of defense against option injection (#431 + SEC-701).
 */
export function gitArgvWithRef(
  gitArgs: readonly string[],
  ref: string,
): ArgvDecision {
  if (!isSafeCommandRef(ref)) {
    return { ok: false, reason: `unsafe git ref: ${JSON.stringify(ref)}`, index: gitArgs.length };
  }
  const args = [...gitArgs, ref];
  return assertSafeArgv(args);
}
