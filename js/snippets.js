// Text snippets: a short trigger + space at the start of a line becomes a BuJo symbol.
// Only fields marked with data-snippets take part:
// - "markdown": the trigger is replaced with the Markdown symbol (raw editor, new note body)
// - "type": the trigger on the first line is removed and the field's type button is switched (quick compose, add row)

export const SNIPPET_TYPE_EVENT = 'bujo:snippet-type';

const TRIGGERS = new Map([
  ['ㅎㅇ', 'todo'], ['td', 'todo'],
  ['ㅈㅇ', 'priority'], ['!!', 'priority'],
  ['ㅇㅈ', 'event'],
  ['ㄴㅌ', 'note']
]);

const SYMBOLS = {
  todo: '- [ ] ',
  priority: '- [ ] * ',
  event: '- `○` ',
  note: '- `–` '
};

const HAS_SYMBOL = /^\s*(?:(?:[-*+•○–]|\d+[.)]|#{1,6})(?:\s|$)|>)/;
const TYPED_INPUTS = new Set(['insertText', 'insertCompositionText', 'insertFromComposition']);

// Returns { start, end, text, key } for the range to replace, or null. `caret` must sit right after the typed space.
export function matchSnippet(value, caret, mode) {
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const m = value.slice(lineStart, caret).match(/^([ \t]*)(\S+) $/);
  // Phone keyboards capitalize the first letter of a line ("Td")
  const key = m && TRIGGERS.get(m[2].toLowerCase());
  if (!key) return null;
  const start = lineStart + m[1].length;
  if (mode === 'type') return lineStart === 0 ? { start, end: caret, text: '', key } : null;
  if (mode !== 'markdown') return null;
  const rest = value.slice(caret).split('\n', 1)[0];
  return HAS_SYMBOL.test(rest) ? null : { start, end: caret, text: SYMBOLS[key], key };
}

function replaceRange(doc, el, { start, end, text }) {
  const expected = el.value.slice(0, start) + text + el.value.slice(end);
  const scrollTop = el.scrollTop;
  el.setSelectionRange(start, end);
  // execCommand keeps the browser's undo history and fires `input` by itself
  try {
    if (text) doc.execCommand('insertText', false, text);
    else doc.execCommand('delete');
  } catch (err) {
    console.debug('[snippets] execCommand failed:', err);
  }
  if (el.value === expected) return;
  el.value = expected;
  el.setSelectionRange(start + text.length, start + text.length);
  el.scrollTop = scrollTop;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function bindSnippets(doc, { defer = (fn) => setTimeout(fn, 0) } = {}) {
  const valueBefore = new WeakMap();
  const armed = new WeakSet(); // fields whose latest change was typing that added text
  let replacing = false;

  const tryExpand = (el) => {
    if (!armed.has(el) || el.readOnly || el.disabled || doc.activeElement !== el) return;
    if (el.selectionStart !== el.selectionEnd) return;
    const hit = matchSnippet(el.value, el.selectionStart, el.dataset.snippets);
    if (!hit) return;
    armed.delete(el);
    replacing = true;
    try {
      replaceRange(doc, el, hit);
    } finally {
      replacing = false;
    }
    if (el.dataset.snippets === 'type') {
      el.dispatchEvent(new CustomEvent(SNIPPET_TYPE_EVENT, { detail: { key: hit.key } }));
    }
  };

  doc.addEventListener('beforeinput', (e) => {
    if (e.target?.dataset?.snippets && !replacing) valueBefore.set(e.target, e.target.value);
  });

  doc.addEventListener('input', (e) => {
    const el = e.target;
    if (!el?.dataset?.snippets || replacing) return;
    const before = valueBefore.get(el);
    valueBefore.delete(el);
    const grew = before === undefined || el.value.length > before.length;
    // Backspacing inside an IME composition also arrives as insertCompositionText, hence the length check.
    // An equal length is the IME re-sending the same text on commit and keeps the previous verdict.
    if (!TYPED_INPUTS.has(e.inputType) || (!grew && el.value.length < before.length)) armed.delete(el);
    else if (grew) armed.add(el);
    // Undo leaves the restored trigger selected, so the next key would erase it
    if (e.inputType === 'historyUndo' && matchSnippet(el.value, el.selectionEnd, el.dataset.snippets)?.start === el.selectionStart) {
      el.setSelectionRange(el.selectionEnd, el.selectionEnd);
    }
    if (!e.isComposing) tryExpand(el);
  });

  // Some keyboards put the space inside the composition: look again once the IME has let go of the text
  doc.addEventListener('compositionend', (e) => {
    const el = e.target;
    if (el?.dataset?.snippets) defer(() => tryExpand(el));
  });
}
