#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/chars.cjs  -  Characters that must never be in a file pushed to Google
 * =============================================================================
 *
 * WHY THIS EXISTS
 *   A raw U+FFFF character (bytes EF BF BF) once ended up in AccountChecks.js.
 *   Node ran it without complaint, so every test passed. In the spreadsheet the
 *   first "Update everything" after the push failed before it started - "Script
 *   menuUpdateEverything experienced an error", 0 seconds, no log, nothing
 *   written. A person reading the file sees nothing wrong.
 *
 *   Text editors, chat windows and web pages also leave other characters that
 *   look like nothing: a non-breaking space pasted into code is a syntax error
 *   that looks like a space; a zero-width space or a text-direction control can
 *   make code read differently from how it runs.
 *
 * WHAT IS REFUSED
 *   control characters (tab, line feed and carriage return are fine), invisible
 *   formatting characters (zero-width, text direction, byte order mark, soft
 *   hyphen), spaces that are not a plain space (non-breaking, line and paragraph
 *   separators), the replacement character (text that was damaged earlier),
 *   non-characters such as U+FFFF, private-use characters and half a surrogate
 *   pair.
 *
 * WHAT IS ALLOWED
 *   Everything else, on purpose: letters, accents, dashes, bullets, arrows. The
 *   code and its comments use a few of them deliberately (an em dash in the
 *   email subject, bullets in the report).
 *
 * Used by scripts/check.cjs (every pushed file) and by the tests.
 * Not pushed to Apps Script (scripts/ is in .claspignore).
 * =============================================================================
 */

'use strict';

const NAMED = {
  0x00a0: 'a non-breaking space (looks like a space, is not one)',
  0x00ad: 'a soft hyphen (invisible)',
  0x061c: 'an Arabic letter mark (invisible text-direction control)',
  0x200b: 'a zero-width space (invisible)',
  0x200c: 'a zero-width non-joiner (invisible)',
  0x200d: 'a zero-width joiner (invisible)',
  0x200e: 'a left-to-right mark (invisible text-direction control)',
  0x200f: 'a right-to-left mark (invisible text-direction control)',
  0x2028: 'a line separator (not a normal line break)',
  0x2029: 'a paragraph separator (not a normal line break)',
  0x202a: 'a text-direction control (can make code read differently from how it runs)',
  0x202b: 'a text-direction control (can make code read differently from how it runs)',
  0x202c: 'a text-direction control (can make code read differently from how it runs)',
  0x202d: 'a text-direction control (can make code read differently from how it runs)',
  0x202e: 'a text-direction control (can make code read differently from how it runs)',
  0x2066: 'a text-direction control (can make code read differently from how it runs)',
  0x2067: 'a text-direction control (can make code read differently from how it runs)',
  0x2068: 'a text-direction control (can make code read differently from how it runs)',
  0x2069: 'a text-direction control (can make code read differently from how it runs)',
  0xfeff: 'a byte order mark (a zero-width no-break space)',
  0xfffd: 'the replacement character (a sign the text was damaged somewhere)',
};

/** Why a code point is refused, or '' when it is fine. */
function reason(cp) {
  if (cp === 9 || cp === 10 || cp === 13 || cp === 32) return '';
  if (cp >= 0xd800 && cp <= 0xdfff) return 'half of a surrogate pair, with no other half';
  if (NAMED[cp] && cp === 0xfffd) return NAMED[cp];
  if ((cp & 0xfffe) === 0xfffe || (cp >= 0xfdd0 && cp <= 0xfdef)) {
    return 'a non-character (the Unicode standard says it is never text)';
  }
  const ch = String.fromCodePoint(cp);
  if (/^\p{Cc}$/u.test(ch)) return 'a control character';
  if (/^\p{Cf}$/u.test(ch)) return NAMED[cp] || 'an invisible formatting character';
  if (/^\p{Co}$/u.test(ch)) return 'a private-use character (it means something only to whoever made it)';
  if (/^[\p{Zs}\p{Zl}\p{Zp}]$/u.test(ch)) return NAMED[cp] || 'a space that is not a plain space';
  return '';
}

/** "U+FFFF" */
function hex(cp) {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Every refused character in a text.
 * @param {string} text
 * @return {!Array<{line: number, col: number, codePoint: number, why: string}>}
 */
function findBadCharacters(text) {
  const out = [];
  let line = 1;
  let col = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    i += cp > 0xffff ? 2 : 1;
    if (cp === 10) {
      line++;
      col = 0;
      continue;
    }
    col++;
    const why = reason(cp);
    if (why) out.push({ line: line, col: col, codePoint: cp, why: why });
  }
  return out;
}

/** One readable line for a problem found by findBadCharacters(). */
function describeProblem(p) {
  return 'line ' + p.line + ', column ' + p.col + ': ' + hex(p.codePoint) + ' - ' + p.why;
}

module.exports = { findBadCharacters, describeProblem, reason, hex };
