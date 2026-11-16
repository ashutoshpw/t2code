const BACKTICK_RUN_PATTERN = /`+/g;

function collectLineCodeSpans(line: string, spans: string[]) {
  const runs = line.includes("`") ? [...line.matchAll(BACKTICK_RUN_PATTERN)] : [];
  if (runs.length < 2) return;
  const runsByLength = new Map<number, number[]>();
  for (const [i, run] of runs.entries()) {
    const indexes = runsByLength.get(run[0].length);
    if (indexes) indexes.push(i);
    else runsByLength.set(run[0].length, [i]);
  }
  const cursorByLength = new Map<number, number>();
  let textStart = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!;
    let backslashes = 0;
    while (run.index - backslashes > textStart && line[run.index - backslashes - 1] === "\\") {
      backslashes += 1;
    }
    // An escaped backtick is literal outside code spans; only closers keep backslashes literal.
    const length = run[0].length - (backslashes % 2);
    const candidates = runsByLength.get(length) ?? [];
    let cursor = cursorByLength.get(length) ?? 0;
    while (cursor < candidates.length && candidates[cursor]! <= i) cursor += 1;
    cursorByLength.set(length, cursor);
    const close = candidates[cursor];
    if (length === 0 || close === undefined) continue;
    const span = line.slice(run.index + run[0].length, runs[close]!.index).trim();
    if (span) spans.push(span);
    i = close;
    textStart = runs[close]!.index + runs[close]![0].length;
  }
}

// A backtick fence's info string cannot contain a backtick: "```a```" is a code span.
const FENCE_OPENER_PATTERN = /^(`{3,}(?![^`]*`)|~{3,})/;
const FENCE_CLOSER_PATTERN = /^(`{3,}|~{3,}) *$/;
const LIST_MARKER_PATTERN = /^(?:[-+*]|(\d{1,9})[.)])( +|$)/;
const THEMATIC_BREAK_PATTERN = /^([-*_]) *(?:\1 *){2,}$/;
const ATX_HEADING_PATTERN = /^#{1,6}(?: |$)/;
const SETEXT_UNDERLINE_PATTERN = /^(?:=+|-+) *$/;
// What ends a paragraph, so a line starting with one is never its lazy continuation.
const PARAGRAPH_INTERRUPTION_PATTERN =
  /^(?:>|`{3,}(?![^`]*`)|~{3,}|(?:[-+*]|\d{1,9}[.)])(?: |$)|#{1,6}(?: |$)|([-*_]) *(?:\1 *){2,}$)/;

const FOOTNOTE_DEFINITION_PATTERN = /^\[\^(?:\\[\\[\]]|\\(?![\\[\]])|[^ \t\r\n\\[\]]){1,999}\]: */;
const TABLE_DELIMITER_PATTERN = /^\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

const BLOCKQUOTE = 0;
// A recovered list block continues within the original code block's four-column prefix.
const RECOVERED_LIST_CODE = -4;

function tableColumnCount(row: string): number {
  const trimmed = row.trimEnd();
  let columns = 1;
  for (const match of trimmed.matchAll(/\\[\\|]|\|/g)) {
    if (match[0] === "|" && match.index > 0 && match.index < trimmed.length - 1) columns += 1;
  }
  return columns;
}

function isTableDelimiter(header: string, line: string): boolean {
  return (
    header.trimEnd() !== "|" &&
    /[|:]/.test(line) &&
    TABLE_DELIMITER_PATTERN.test(line) &&
    tableColumnCount(line) === tableColumnCount(header)
  );
}

function expandMarkdownLine(line: string): string {
  const source = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!source.includes("\t")) return source;
  let column = 0;
  return source.replace(/\t|[^\t]+/g, (part) => {
    const expanded = part === "\t" ? " ".repeat(4 - (column % 4)) : part;
    column += expanded.length;
    return expanded;
  });
}

function markdownIndent(source: string, position: number): number {
  let indent = 0;
  while (source[position + indent] === " ") indent += 1;
  return indent;
}

function blockquoteContentStart(source: string, marker: number): number {
  return marker + (source[marker + 1] === " " ? 2 : 1);
}

function matchMarkdownContainers(
  source: string,
  containers: readonly number[],
  blankEndsItemAt = -1,
) {
  let position = 0;
  let matched = 0;
  for (const container of containers) {
    const indent = markdownIndent(source, position);
    const first = source[position + indent];
    if (container === BLOCKQUOTE) {
      if (indent > 3 || first !== ">") break;
      position = blockquoteContentStart(source, position + indent);
    } else if (first === undefined) {
      if (matched === blankEndsItemAt) break;
    } else if (indent >= Math.abs(container)) {
      position += Math.abs(container);
    } else {
      break;
    }
    matched += 1;
  }
  return { position, matched };
}

// List recovery prefixes the first line as prose. A table delimiter or a setext underline
// can still turn that first block into a table or heading, which the renderer leaves literal.
function recoveredListStartsWithParagraph(
  lines: readonly string[],
  index: number,
  header: string,
  containers: readonly number[],
): boolean {
  for (let next = index + 1; next < lines.length; next += 1) {
    const source = expandMarkdownLine(lines[next]!);
    const { position, matched } = matchMarkdownContainers(source, containers);
    if (matched < containers.length) break;
    const indent = markdownIndent(source, position);
    const content = source.slice(position + indent);
    if (!content || indent < 4) break;
    if (indent >= 8) continue;
    if (SETEXT_UNDERLINE_PATTERN.test(content)) return false;
    if (PARAGRAPH_INTERRUPTION_PATTERN.test(content) || FOOTNOTE_DEFINITION_PATTERN.test(content)) {
      break;
    }
    if (next === index + 1 && isTableDelimiter(`x ${header}`, content)) return false;
  }
  return true;
}

// Normalize lone CR without changing offsets or splitting CRLF into two line endings.
function normalizeLoneCarriageReturns(text: string): string {
  return text.replace(/\r(?!\n)/g, "\n");
}

export function extractInlineCodeSpans(text: string): string[] {
  if (!text.includes("`")) return [];
  const spans: string[] = [];
  visitMarkdownLines(normalizeLoneCarriageReturns(text), (line, _start, code) => {
    if (!code) collectLineCodeSpans(line, spans);
  });
  return spans;
}

/**
 * Visits text and code lines. Blockquotes and list items are tracked line by line as
 * CommonMark nests them, because a fence closes only at its own container's indentation and ends
 * with that container. A full parse would be exact but costs about 100x this scan, which runs on
 * every streamed chunk.
 */
function visitMarkdownLines(
  text: string,
  visit: (line: string, start: number, code: boolean) => void,
) {
  // Open containers, outermost first: blockquotes, indented content, and recovered list code.
  const containers: number[] = [];
  let fence: { marker: string; indented: boolean } | null = null;
  // Whether the previous line left a paragraph open, and whether indented code is still open:
  // micromark lets neither be interrupted by an empty list item or one not numbered 1.
  let paragraph = false;
  let indentedCode = false;
  // A table has a header candidate until its delimiter row opens the body.
  let table: { depth: number; header?: string } | undefined;
  // Depth of an item that has only its marker so far; a blank line next ends it.
  let emptyItemDepth = 0;
  let lineStart = 0;
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const previousTable = table;
    table = undefined;
    const start = lineStart;
    lineStart += line.length + 1;
    const source = expandMarkdownLine(line);
    const containerCount = containers.length;
    const prefix = matchMarkdownContainers(source, containers, emptyItemDepth - 1);
    const { matched } = prefix;
    let { position } = prefix;
    emptyItemDepth = 0;
    let indent = 0;
    let content = "";
    const readIndent = () => {
      indent = markdownIndent(source, position);
      content = source.slice(position + indent);
    };
    readIndent();

    if (fence) {
      if (matched === containers.length) {
        if (content === "") continue;
        // A fence written inside indented code ends with that code.
        if (!fence.indented || indent >= 4) {
          visit(line, start, true);
          const closer = FENCE_CLOSER_PATTERN.exec(content)?.[1];
          if (
            closer?.startsWith(fence.marker[0]!) &&
            closer.length >= fence.marker.length &&
            (fence.indented || indent <= 3)
          ) {
            fence = null;
            paragraph = false;
          }
          continue;
        }
      }
      fence = null;
      paragraph = false;
    }

    if (matched < containers.length) {
      if (
        paragraph &&
        content !== "" &&
        containers.lastIndexOf(RECOVERED_LIST_CODE) < matched &&
        (indent >= 4 ||
          (!PARAGRAPH_INTERRUPTION_PATTERN.test(content) &&
            !FOOTNOTE_DEFINITION_PATTERN.test(content)))
      ) {
        visit(line, start, false);
        continue;
      }
      containers.length = matched;
      paragraph = false;
      indentedCode = false;
    }
    // micromark decides this once per line, and not at all on a line that closed a container.
    const interrupts = paragraph || indentedCode;
    const closedContainer = matched < containerCount;

    for (;;) {
      if (content === "") {
        paragraph = false;
        break;
      }
      const opener = FENCE_OPENER_PATTERN.exec(content)?.[1];
      if (indent >= 4) {
        if (!paragraph && !closedContainer) indentedCode = true;
        // Inside a paragraph an indented line is text, where only a backtick run opens code (a span).
        if (opener && (!paragraph || opener[0] === "`")) {
          fence = { marker: opener, indented: true };
          visit(line, start, true);
        } else {
          visit(line, start, !paragraph);
        }
        break;
      }
      indentedCode = false;
      if (opener) {
        fence = { marker: opener, indented: false };
        visit(line, start, true);
        break;
      }
      if (content[0] === ">") {
        containers.push(BLOCKQUOTE);
        position = blockquoteContentStart(source, position + indent);
        paragraph = false;
        readIndent();
        continue;
      }
      if (THEMATIC_BREAK_PATTERN.test(content)) {
        paragraph = false;
        break;
      }
      const footnote = FOOTNOTE_DEFINITION_PATTERN.exec(content);
      if (footnote) {
        containers.push(4);
        position += indent + footnote[0].length;
        paragraph = false;
        readIndent();
        continue;
      }
      const item = LIST_MARKER_PATTERN.exec(content);
      const emptyItem = item?.[0].length === content.length;
      // Only a non-empty item, numbered 1 if ordered, starts a list in the middle of a block.
      if (
        item &&
        !(interrupts && (emptyItem || (item[1] !== undefined && Number(item[1]) !== 1)))
      ) {
        const padding = item[2]!.length;
        const width = item[0].length - padding + (emptyItem || padding > 4 ? 1 : padding);
        containers.push(indent + width);
        if (emptyItem) emptyItemDepth = containers.length;
        position += indent + width;
        paragraph = false;
        readIndent();
        // The renderer recovers same-line indented list code with whitespace left in its value.
        if (
          !emptyItem &&
          padding > 5 &&
          recoveredListStartsWithParagraph(lines, index, content, containers)
        ) {
          containers.push(RECOVERED_LIST_CODE);
          visit(line, start, false);
          paragraph = true;
          break;
        }
        continue;
      }
      visit(line, start, false);
      if (
        ATX_HEADING_PATTERN.test(content) ||
        (paragraph && SETEXT_UNDERLINE_PATTERN.test(content))
      ) {
        paragraph = false;
      } else if (
        previousTable?.depth === containers.length &&
        !closedContainer &&
        (previousTable.header === undefined || isTableDelimiter(previousTable.header, content))
      ) {
        table = { depth: containers.length };
        paragraph = false;
      } else {
        table = { depth: containers.length, header: content };
        paragraph = true;
      }
      break;
    }
  }
}

function markdownRunEndFinder(markdown: string, delimiter: RegExp) {
  let runStart = -1;
  let runEnd = -1;
  return (start: number) => {
    if (start >= runStart && start <= runEnd) return runEnd;
    delimiter.lastIndex = start;
    runStart = start;
    let match = delimiter.exec(markdown);
    while (match?.[0].length === 2 && match[0][0] === "\\") match = delimiter.exec(markdown);
    runEnd = match?.index ?? markdown.length;
    return runEnd;
  };
}

function markdownLinkTailScanner(markdown: string) {
  // A blank line ends the paragraph, so no part of a link's tail runs past one.
  const whitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n]|\n[ \t\r]*\n/g);
  // Escape pairs (`\"`, `\\`) match so the finder can skip them.
  const doubleQuoteEnd = markdownRunEndFinder(markdown, /\\[\\"]|"|\n[ \t\r]*\n/g);
  const singleQuoteEnd = markdownRunEndFinder(markdown, /\\[\\']|'|\n[ \t\r]*\n/g);
  const parenthesisEnd = markdownRunEndFinder(markdown, /\\[\\()]|[()]|\n[ \t\r]*\n/g);
  const titleWhitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n]|\n[ \t\r]*\n/g);
  return (start: number) => {
    const end = whitespaceEnd(start);
    const quote = markdown[end];
    if (quote === ")") return end + 1;
    if (end === start || (quote !== '"' && quote !== "'" && quote !== "(")) return null;
    const titleEnd =
      quote === '"' ? doubleQuoteEnd : quote === "'" ? singleQuoteEnd : parenthesisEnd;
    const quoteEnd = titleEnd(end + 1);
    if (markdown[quoteEnd] !== (quote === "(" ? ")" : quote)) return null;
    const close = titleWhitespaceEnd(quoteEnd + 1);
    return markdown[close] === ")" ? close + 1 : null;
  };
}

// micromark's own nesting limit. It also keeps link scanning linear: a scan only runs past another
// link's opening parenthesis while that parenthesis counts toward this depth.
const MAX_BARE_DESTINATION_PAREN_DEPTH = 32;

function bareMarkdownLinkDestinationEnd(markdown: string, start: number): number | null {
  // Destinations end at ASCII spaces and controls but not NUL, which micromark reads as U+FFFD.
  const delimiter = /[\x01-\x20\x7f()\\]/g;
  delimiter.lastIndex = start;
  let depth = 0;
  while (true) {
    const index = delimiter.exec(markdown)?.index ?? markdown.length;
    const char = markdown[index];
    if (char === "\\") {
      if (/[()\\]/.test(markdown[index + 1] ?? "")) delimiter.lastIndex = index + 2;
    } else if (char === "(") {
      if (depth === MAX_BARE_DESTINATION_PAREN_DEPTH) return null;
      depth += 1;
    } else if (char === ")" && depth > 0) {
      depth -= 1;
    } else {
      return depth === 0 ? index : null;
    }
  }
}

export function markdownLinkDestinationScanner(markdown: string) {
  const whitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n]|\n[ \t\r]*\n/g);
  const angleEnd = markdownRunEndFinder(markdown, /\\[\\<>]|[<>\r\n]/g);
  // Separate caches keep scans moving forward when angle destinations fall back to bare ones.
  const angleTail = markdownLinkTailScanner(markdown);
  const bareTail = markdownLinkTailScanner(markdown);
  return (start: number) => {
    if (markdown[start] !== "(") return null;
    const hrefStart = whitespaceEnd(start + 1);
    if (markdown[hrefStart] === "<") {
      const hrefEnd = angleEnd(hrefStart + 1);
      if (hrefEnd > hrefStart + 1 && markdown[hrefEnd] === ">") {
        const end = angleTail(hrefEnd + 1);
        if (end !== null) return { hrefStart: hrefStart + 1, hrefEnd, end };
      }
    }
    const hrefEnd = bareMarkdownLinkDestinationEnd(markdown, hrefStart);
    if (hrefEnd === null) return null;
    const end = bareTail(hrefEnd);
    return end === null ? null : { hrefStart, hrefEnd, end };
  };
}

// Code block lines become spaces, keeping every offset.
function blankCodeBlocks(text: string): string {
  if (!/ {4}|\t|```|~~~/.test(text)) return text;
  let blanked = "";
  let copied = 0;
  visitMarkdownLines(text, (line, start, code) => {
    if (!code) return;
    blanked += text.slice(copied, start) + line.replace(/[^\r]/g, " ");
    copied = start + line.length;
  });
  return blanked + text.slice(copied);
}

// Labels may nest balanced brackets (`[the [docs] guide](...)`), and the composer escapes them
// (`[\[id\].tsx](...)`), so `\[` and `\]` never count. A blank line ends the paragraph and its labels.
export function extractMarkdownLinkHrefs(text: string): string[] {
  const markdown = blankCodeBlocks(normalizeLoneCarriageReturns(text));
  const hrefs: string[] = [];
  const scanDestination = markdownLinkDestinationScanner(markdown);
  const paragraphEnd = markdownRunEndFinder(markdown, /\n[ \t\r]*\n/g);
  // A code span closes at the next run of as many backticks in its paragraph.
  const closersByLength = new Map<number, { ends: number[]; next: number }>();
  for (const run of markdown.matchAll(/`+/g)) {
    const closers = closersByLength.get(run[0].length) ?? { ends: [], next: 0 };
    closers.ends.push(run.index + run[0].length);
    closersByLength.set(run[0].length, closers);
  }
  // Only punctuation forms an escape pair. A newline still starts a paragraph break.
  const bracket = /\\[!-/:-@[-`{-~]|!\[|[[\]]|`+|\n[ \t\r]*\n/g;
  const openers: boolean[] = [];
  for (let match = bracket.exec(markdown); match; match = bracket.exec(markdown)) {
    if (match[0].startsWith("\\")) continue;
    if (match[0].startsWith("`")) {
      const length = match[0].length;
      const closers = closersByLength.get(length) ?? { ends: [], next: 0 };
      while ((closers.ends[closers.next] ?? Infinity) - length < bracket.lastIndex) closers.next++;
      const end = closers.ends[closers.next];
      if (end !== undefined && end - length <= paragraphEnd(bracket.lastIndex)) {
        bracket.lastIndex = end;
      }
    } else if (match[0].startsWith("\n")) {
      openers.length = 0;
    } else if (match[0].endsWith("[")) {
      openers.push(match[0] === "![");
    } else if (openers.length > 0) {
      const image = openers.pop();
      const destination = scanDestination(match.index + 1);
      if (!destination) continue;
      // A link cannot contain a link, but it can contain an image.
      if (!image) openers.length = 0;
      bracket.lastIndex = destination.end;
      const href = markdown.slice(destination.hrefStart, destination.hrefEnd);
      if (href) hrefs.push(href);
    }
  }
  return hrefs;
}
