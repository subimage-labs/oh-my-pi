/** @jsxImportSource @oh-my-pi/pi-tui */
/** The sticky prompt: a fullscreen transcript scrolled past its prompt pins it over the top rows of its window. */
import { type AsymmetricMatcher, afterEach, describe, expect, it } from "bun:test";
import { For, type JSXNode, type Signal, signal, type UiNode } from "@oh-my-pi/pi-tui";
import type { TranscriptScroll } from "@oh-my-pi/pi-tui/term/backend";
import { defineRolePainter } from "@oh-my-pi/pi-tui/term/paint";
import { createTestTerminal, type TestTerminal, type TestTerminalOptions } from "@oh-my-pi/pi-tui/testing/terminal";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { PLAIN_THEME } from "@oh-my-pi/pi-tui/theme/plain";

const COLUMNS = 80; // wide enough that the bar spells its words
const WINDOW = 9; // rows above the dock (the window); nine: ask-2's whole pin stays within half the transcript rows
const WORDS = ["Prev", "Next", "Latest"] as const;
type Word = (typeof WORDS)[number];
const BAR_ROW = /^(?=.*Prev)(?=.*Next)(?=.*Latest)/; // a bar: a row with its three words
const noScrollbar = (row: string): string => row.slice(0, COLUMNS - 1).trimEnd(); // a frame row less the scrollbar's cell
const OPEN_ASK2: readonly string[] = ["ask-2a", "", "ask-2b"]; // the second prompt's text rows: what its pin unfolds to
const TALL = "\x1b]66;s=2;QQ\x1b\\"; // a text drawn two rows tall (OSC 66); the row after it is the span's lower half
const IMAGE = "\u{10EEEE}"; // an image row: the Kitty graphics placeholder

type Item = {
	readonly lines: readonly string[];
	readonly prompt?: boolean;
	readonly role?: string;
	readonly onSelect?: (item: string) => void; // where a click on one of its rows goes
};
const block = (prefix: string, count: number): Item => ({
	lines: Array.from({ length: count }, (_, i) => `${prefix}${i}`),
});
const prompt = (lines: readonly string[]): Item => ({ lines, prompt: true });
const ask = (...text: string[]): Item => prompt(["", ...text, ""]); // a submitted prompt: its text rows between blank rows
const LATER = [prompt(["Q1", "Q2", "Q3"]), prompt(["P1", "P2", "P3"])] as const; // a prompt, and one after a pinned prompt
/** A prompt with a thirteen-row answer, then one a nine-row window shows near its tail, under a pin. */
const NEAR_TAIL = [prompt(["Q"]), block("a", 13), prompt(["Q2"]), block("b", 6)] as const;

interface Transcript {
	readonly gap: number; // blank rows between two blocks
	readonly items: Signal<readonly Item[]>;
	readonly blocks: readonly Item[];
	readonly lines: readonly string[]; // every row in order, the blank rows between blocks included
	row(item: Item, index?: number): number; // the document row of the block's row `index`, its first by default
	landing(item: Item): number; // where `Prev`/`Next` land: the row after its last text row, or two above the next block
	isPrompt(node: UiNode): boolean;
}

/** A transcript of `blocks`: `gap` blank rows (the separator) before each block but the first. */
function transcript(gap: number, ...blocks: readonly Item[]): Transcript {
	const lines: string[] = [];
	const tops = blocks.map(item => {
		if (lines.length) lines.push(...Array.from({ length: gap }, () => ""));
		lines.push(...item.lines);
		return lines.length - item.lines.length;
	});
	const row = (item: Item, index = 0): number => tops[blocks.indexOf(item)]! + index;
	return {
		gap,
		items: signal<readonly Item[]>(blocks),
		blocks,
		lines,
		row,
		landing(item) {
			const next = blocks.at(blocks.indexOf(item) + 1);
			const last = item.lines.findLastIndex(line => line.trim() !== "");
			const end = row(item, last) + 1;
			return next ? Math.max(end, row(next) - 2) : end;
		},
		isPrompt(node) {
			const props = node.props() as { lines?: readonly string[] }; // a `rows` block paints its `lines` as they are
			return blocks.some(item => item.prompt && item.lines === props.lines);
		},
	};
}

/** Two prompts with long answers behind an opening block, a blank row between blocks as the application has. */
function conversation() {
	const opening = block("z", 3);
	const ask1 = ask("ask-1a", "", "ask-1b");
	const first = block("a", 10);
	const ask2 = prompt(["", "ask-2a", "", "ask-2b", "", "", ""]);
	const second = block("b", 20);
	return { ...transcript(1, opening, ask1, first, ask2, second), opening, ask1, first, ask2, second };
}

const terms: TestTerminal[] = [];
afterEach(() => terms.splice(0).forEach(term => term.dispose()));

/** `dock: "none"`: no dock rows, so the search bar's closing hands its row to the window. */
type Options = TestTerminalOptions & { readonly dock?: "none" };

const blockNode = (item: Item): JSXNode => <rows role={item.role} lines={item.lines} onSelect={item.onSelect} />;

/** A fullscreen terminal over `doc`: a one-row dock, no scrollbar, three wheel rows. */
function open(doc: Transcript, copied: string[], { dock, ...options }: Options = {}): TestTerminal {
	const main = <For each={doc.items}>{blockNode}</For>;
	const term = createTestTerminal(() => ({ main, dock: <rows lines={dock ? [] : ["> prompt"]} /> }), {
		columns: COLUMNS,
		rows: WINDOW + 1,
		separator: () => doc.gap,
		screen: () => "fullscreen",
		scrollbar: () => false,
		wheelLines: () => 3,
		copySelection: text => copied.push(text),
		isPrompt: doc.isPrompt,
		...options,
	});
	terms.push(term);
	return term;
}

/** `sticky` pins prompts; `stock` is the same terminal without the feature: the frame a pin must leave alone. */
function pair(doc: Transcript, options: Options = {}) {
	const copied: string[] = [];
	return {
		copied,
		sticky: open(doc, copied, { ...options, stickyPrompt: () => true }),
		stock: open(doc, copied, options),
	};
}

/** Scroll by `by`, as a key or a bar word does, and paint. */
function scroll(term: TestTerminal, by: TranscriptScroll): void {
	term.backend.scroll(by);
	term.render();
}

/** Scroll to the top, then `rows` down: the stock frame's row 0 is document row `rows`. */
function scrollTo(rows: number, ...terminals: readonly TestTerminal[]): void {
	for (const term of terminals) {
		term.backend.scroll("start");
		scroll(term, rows);
	}
}

function mouse(term: TestTerminal, action: "press" | "release" | "drag", row: number, col: number): void {
	term.mouse({ action, row, col, button: "left", mods: [] });
}

/** A left click on one cell; with `to`, a drag along the row to it first. */
function click(term: TestTerminal, row: number, col = 2, to?: number): void {
	mouse(term, "press", row, col);
	if (to === undefined) return mouse(term, "release", row, col);
	mouse(term, "drag", row, to);
	term.mouse({ row, col: to, button: "none", action: "release", mods: [] });
}

/** Column of `word` in the bar on `row`: its first cell, its last with `last`. The word must be there. */
function wordCol(term: TestTerminal, row: number, word: Word, last = false): number {
	const start = term.screen()[row]!.indexOf(word);
	expect(start).toBeGreaterThan(0);
	return start + (last ? word.length - 1 : 0);
}

/** `stock`'s frame with a pin laid over the top rows it covers: `text`, then the bar. */
function pinned(stock: TestTerminal, ...text: readonly string[]): (string | AsymmetricMatcher)[] {
	return [...text, expect.stringMatching(BAR_ROW), ...stock.screen().slice(text.length + 1)];
}

const paint = (code: string, text: string): string => `\x1b[${code}m${text}\x1b[0m`;
/** A theme whose colors name themselves: 31 for the rule's color (`borderMuted`), 32 for `text`, 33 for `dim`. */
const CODES: Record<string, string> = { borderMuted: "31", text: "32", dim: "33" };
const TAGGED: Theme = { ...PLAIN_THEME, fg: (color, text) => paint(CODES[color] ?? "", text) };

/** A prompt whose first row is a badge: given one row, its painter keeps the question. */
defineRolePainter("rows", "test.badge-prompt", (_node, cx) => ({
	rows: cx.height === 1 ? ["question"] : ["badge", "question", "more", ""],
}));

/** An answer whose every row is a mouse target and whose caret sits at the end of its last row. */
defineRolePainter("rows", "test.hits-caret", (node, cx) => {
	const { lines } = node.props() as { lines: readonly string[] };
	const hits = lines.map((item, row) => ({ row, col: 0, width: cx.width, height: 1, node, item }));
	return { rows: lines, hits, cursor: { row: lines.length - 1, col: lines.at(-1)!.length } };
});

describe("fullscreen sticky prompt", () => {
	it("pins only with the accessor on, in fullscreen with isPrompt, and reads it afresh after any scroll", () => {
		const doc = conversation();
		const on = signal(false);
		const blind: TestTerminalOptions = { isPrompt: undefined }; // without it the prompt jumps land elsewhere
		const inline: TestTerminalOptions = { screen: () => "inline" };
		const both = (v: TestTerminalOptions, pin: Signal<boolean> | (() => boolean)) =>
			[open(doc, [], { ...v, stickyPrompt: pin }), open(doc, [], v)] as const;
		// The feature on in every pair: the first reads the signal, the others lack what a pin needs.
		const off = [both({}, on), both(blind, () => true), both(inline, () => true)];
		scrollTo(doc.row(doc.second, 7), ...off.flat());
		// Fullscreen: ask-2a is above the window, a pin would cover b7. Inline: no prompt text is on screen.
		expect(off[0]![1].screen()[0]).toBe("b7");
		expect(off[2]![1].screen().some(row => row.startsWith("ask"))).toBe(false);
		for (const by of ["previous-prompt", "next-prompt", "page-up", "end"] as const) {
			for (const [term, stock] of off) {
				scroll(term, by);
				scroll(stock, by);
				expect(term.screen()).toEqual(stock.screen());
			}
			if (by === "previous-prompt") expect(off[0]![1].screen()[2]).toBe("ask-2a"); // the moves are not idle
		}
		// Read afresh on every frame: on shows the pin, off the stock frame again.
		const [sticky, stock] = off[0]!;
		scrollTo(doc.row(doc.second, 7), sticky, stock);
		on.set(true);
		sticky.render();
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		on.set(false);
		sticky.render();
		expect(sticky.screen()).toEqual(stock.screen());
	});

	it("pins the prompt's first text row as painted, over a bar with Prev, Next and Latest at its right end", () => {
		const doc = transcript(0, prompt(["", "\x1b[33mq-first\x1b[0m", "q-second", ""]), block("a", 12));
		const [asked, answer] = doc.blocks;
		const { sticky, stock } = pair(doc);
		scrollTo(doc.row(answer, 0), sticky, stock);
		expect(sticky.screen()).toEqual(pinned(stock, "q-first"));
		// As the block painted it, escapes included: the stock frame's own row where that text is on screen.
		scrollTo(doc.row(asked, 1), stock);
		expect(stock.screen()[0]).toBe("q-first");
		expect(sticky.rows()[0]?.trimEnd()).toBe(stock.rows()[0]?.trimEnd());
		const bar = sticky.screen()[1]!;
		expect(bar.match(/Prev|Next|Latest/g)).toEqual([...WORDS]);
		expect(bar.indexOf("Prev")).toBeGreaterThanOrEqual(COLUMNS / 2); // in the right half, over no transcript text
		expect(doc.lines.filter(line => line.trim() !== "" && bar.includes(line))).toEqual([]);
	});

	it("covers rows and never pushes them: under the pin the raw rows are the stock's, tail or scrolled back", () => {
		for (const scrollbar of [false, true]) {
			const doc = conversation();
			const { sticky, stock } = pair(doc, { scrollbar: () => scrollbar });
			const covers = (following: boolean, ...text: readonly string[]): void => {
				expect(sticky.backend.following).toBe(following);
				// The pin's rows carry the scrollbar's column too: without it they are the prompt's rows.
				const top = sticky.screen().slice(0, text.length + 1);
				expect(top.map(noScrollbar)).toEqual([...text, expect.stringMatching(BAR_ROW)]);
				expect(sticky.rows().slice(text.length + 1)).toEqual(stock.rows().slice(text.length + 1));
			};
			covers(true, "ask-2a"); // following the tail
			doc.items.set([...doc.items.peek(), block("c", 3)]);
			for (const term of [sticky, stock]) term.render();
			covers(true, "ask-2a");
			scrollTo(doc.row(doc.second, 0), sticky, stock); // arrived, then scrolled back
			covers(false, "ask-2a");
			click(sticky, 0);
			covers(false, ...OPEN_ASK2);
		}
	});

	it("pins the nearest prompt at or above the top row, never one on screen, one row away or without text", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		const cases: readonly [number, string | undefined][] = [
			[doc.row(doc.opening, 1), undefined], // no prompt above the top row
			[doc.row(doc.ask1, 1), undefined], // the prompt's text is the top row
			[doc.row(doc.ask1, 2), undefined], // ask-1b is still on screen below it
			[doc.row(doc.ask1, 4), "ask-1a"], // a blank row after the text: the prompt's text has scrolled above
			[doc.row(doc.first, 9), undefined], // a9 on top, the next prompt a row below: too close to pin over
			[doc.row(doc.ask2, 0), undefined], // the next prompt's first row is the top row: its text is on screen
			[doc.row(doc.ask2, 4), "ask-2a"], // its text has scrolled above: the new prompt pins
		];
		for (const [top, text] of cases) {
			scrollTo(top, sticky, stock);
			expect({ top, frame: sticky.screen() }).toEqual({ top, frame: text ? pinned(stock, text) : stock.screen() });
		}
		// A blank prompt block after an answer is the next prompt: ask-1 pins over its answer; past it nothing pins.
		const blank = transcript(0, block("z", 3), ask("ask-1a"), block("a", 10), prompt(["", "   "]), block("b", 20));
		const [, , first, , answer] = blank.blocks;
		const past = pair(blank);
		scrollTo(blank.row(first, 4), past.sticky, past.stock);
		expect(past.sticky.screen()).toEqual(pinned(past.stock, "ask-1a"));
		scrollTo(blank.row(answer, 7), past.sticky, past.stock);
		expect(past.sticky.screen()[0]).toBe("b7");
		expect(past.sticky.screen()).toEqual(past.stock.screen());
	});

	it("pins over three transcript rows or more, and shows every row the stock can, never only under a pin", () => {
		const doc = conversation();
		// Window rows and the scrollbar; `least`: the transcript rows the window shows wherever it is scrolled.
		const sizes = [
			{ rows: 4, scrollbar: false },
			{ rows: 3, scrollbar: true },
			{ rows: 3, scrollbar: false },
		];
		for (const { rows: windowRows, scrollbar } of sizes) {
			const { sticky, stock } = pair(doc, { rows: windowRows + 1, scrollbar: () => scrollbar });
			const least = windowRows - Number(!scrollbar);
			const shown = new Set<number>();
			let pins = false;
			for (let top = 0; top <= doc.lines.length - windowRows; top++) {
				scrollTo(top, sticky, stock);
				const frame = stock.screen();
				const count = frame.length - 1 - Number(frame.at(-2)?.startsWith("↓")); // transcript rows shown
				const pin = sticky.screen().findIndex(row => BAR_ROW.test(row)) + 1;
				for (let row = top + pin; row < top + count; row++) shown.add(row);
				pins ||= pin > 0;
				expect(sticky.rows().slice(pin)).toEqual(stock.rows().slice(pin));
			}
			expect({ least, pins }).toEqual({ least, pins: least >= 3 });
			expect(doc.lines.filter((_, row) => !shown.has(row))).toEqual([]);
		}
	});

	it("drops the pin while the search bar is open and brings it back when it closes", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		scrollTo(doc.row(doc.second, 0), sticky, stock);
		expect(sticky.backend.openSearch()).toBe(true);
		stock.backend.openSearch();
		for (const term of [sticky, stock]) term.render();
		expect(stock.screen().at(-1)).not.toBe("> prompt"); // the bar has the dock's row
		expect(sticky.screen()).toEqual(stock.screen());
		for (const term of [sticky, stock]) term.press("escape");
		expect(stock.screen().at(-1)).toBe("> prompt");
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
	});

	it("unfolds on a press anywhere along a pinned row or the bar outside its words; a second press folds", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		scrollTo(doc.row(doc.second, 0), sticky, stock);
		const folded = pinned(stock, "ask-2a");
		const unfolded = pinned(stock, ...OPEN_ASK2);
		mouse(sticky, "press", 0, 2); // a text row
		expect(sticky.screen()).toEqual(unfolded);
		mouse(sticky, "release", 0, 2);
		expect(sticky.screen()).toEqual(unfolded);
		// The unfolded pin's bar is its last row: left of the words, it folds.
		click(sticky, 3, 2);
		expect(sticky.screen()).toEqual(folded);
		click(sticky, 1, wordCol(sticky, 1, "Next") - 1); // between two words: outside them as well
		expect(sticky.screen()).toEqual(unfolded);
		click(sticky, 6); // below the pin: an ordinary click leaves it as it is
		expect(sticky.screen()).toEqual(unfolded);
		// Also in a column the terminal gained since the pin was painted, far past the text the row shows.
		sticky.resize(COLUMNS + 20, WINDOW + 1);
		stock.resize(COLUMNS + 20, WINDOW + 1);
		click(sticky, 3, COLUMNS + 10);
		expect(sticky.screen()).toEqual(folded);
	});

	it("unfolds to half the rows less the bar, one at least, at the tail too, never over the next prompt or past an image", () => {
		const [asked, answer] = [ask("p0", "p1", "p2", "p3", "p4"), block("a", 30)];
		const doc = transcript(0, asked, answer);
		// No prompt after the first block: the half rule alone bounds its pin. Following the tail, nine rows: three of text.
		const tail = pair(doc);
		click(tail.sticky, 0);
		expect(tail.sticky.screen()).toEqual(pinned(tail.stock, "p0", "p1", "p2"));
		// Eight window rows: seven transcript rows one row above the tail, two of text there, and the same two at the tail.
		const even = pair(doc, { rows: WINDOW });
		scrollTo(doc.lines.length - WINDOW, even.sticky, even.stock);
		click(even.sticky, 0);
		expect(even.sticky.screen()).toEqual(pinned(even.stock, "p0", "p1"));
		scroll(even.sticky, "end");
		scroll(even.stock, "end");
		expect(even.sticky.backend.following).toBe(true);
		expect(even.sticky.screen()).toEqual(pinned(even.stock, "p0", "p1"));
		// Four window rows scrolled back: three transcript rows; half, less the bar, is none: the first row only.
		const least = pair(doc, { rows: 5 });
		scrollTo(doc.row(answer, 3), least.sticky, least.stock);
		click(least.sticky, 0);
		expect(least.sticky.screen()).toEqual(pinned(least.stock, "p0"));
		// Thirteen window rows would admit the whole prompt: the next prompt's first row bounds its pin instead.
		const next = transcript(0, asked, block("a", 10), prompt(["ask-2a", ""]), block("b", 20));
		for (const [down, text] of [
			[8, ["p0"]], // two rows to the next prompt: one row of text, then ask-2a in sight
			[7, ["p0", "p1"]], // three rows: two of text
		] as const) {
			const wide = pair(next, { rows: 14 });
			scrollTo(next.row(next.blocks[1]!, down), wide.sticky, wide.stock);
			click(wide.sticky, 0);
			expect({ down, frame: wide.sticky.screen() }).toEqual({ down, frame: pinned(wide.stock, ...text) });
		}
		// Half the rows would be three: the pin stops above its first image row, and the press changes nothing.
		for (const { row, to } of [
			{ row: IMAGE, to: ["Q1"] },
			{ row: "Q2", to: ["Q1", "Q2", "Q3"] },
		]) {
			const part = pair(transcript(0, prompt(["Q1", row, "Q3"]), block("a", 20)));
			scrollTo(8, part.sticky, part.stock);
			expect(part.sticky.screen()).toEqual(pinned(part.stock, "Q1")); // the frame before the press
			click(part.sticky, 0);
			expect(part.sticky.screen()).toEqual(pinned(part.stock, ...to));
		}
	});

	it("folds a pin that comes back after its prompt left the top, and never unfolds the next prompt", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		const b0 = doc.row(doc.second, 0);
		scrollTo(b0, sticky, stock);
		click(sticky, 0);
		expect(sticky.screen()).toEqual(pinned(stock, ...OPEN_ASK2));
		scrollTo(doc.row(doc.ask2, 3), sticky, stock); // ask-2b back on top: no pin
		expect(sticky.screen()[0]).toBe("ask-2b");
		expect(sticky.screen()).toEqual(stock.screen());
		scrollTo(b0, sticky, stock);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		// Unfold ask-1's pin, then jump to b0 in one step: no frame without a pin between, yet ask-2 starts folded.
		const a5 = doc.row(doc.first, 5);
		scrollTo(a5, sticky, stock);
		click(sticky, 0);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-1a", "", "ask-1b"));
		scroll(sticky, b0 - a5);
		scrollTo(b0, stock);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
	});

	it("scrolls on a wheel report over the pin, its bar included, as over any window row", () => {
		const doc = conversation();
		const { sticky } = pair(doc);
		const start = doc.row(doc.second, 7);
		scrollTo(start, sticky);
		// Folded, a two-row pin: its text row, its bar, a transcript row. Unfolded, four: a lower text row, its bar.
		for (const pin of [2, 4]) {
			if (pin === 4) click(sticky, 0);
			let top = start;
			for (const row of [pin - 2, pin - 1, pin + 3]) {
				for (const button of ["wheel-up", "wheel-down"] as const) {
					sticky.mouse({ row, col: 0, button, action: "press", mods: [] });
					top += button === "wheel-up" ? -3 : 3;
					const hit = `${pin}:${row}:${button}`;
					const shown = sticky.screen().slice(pin, pin + 2);
					expect([hit, ...shown]).toEqual([hit, ...doc.lines.slice(top + pin, top + pin + 2)]);
				}
			}
		}
	});

	it("pages and half-pages by the rows under the pin, folded or unfolded, down and back up", () => {
		const doc = conversation();
		const top = doc.landing(doc.ask2);
		for (const text of [["ask-2a"], OPEN_ASK2] as const) {
			// The stock frame's eight transcript rows less the pin: a page moves by them all, a half by half.
			const room = WINDOW - text.length - 2;
			const moves = [
				["page-down", "page-up", room],
				["half-down", "half-up", room >> 1],
			] as const;
			for (const [by, back, rows] of moves) {
				const { sticky, stock } = pair(doc);
				scrollTo(top, sticky, stock);
				if (text.length > 1) click(sticky, 0);
				scroll(sticky, by);
				scrollTo(top + rows, stock);
				expect({ by, frame: sticky.screen() }).toEqual({ by, frame: pinned(stock, ...text) });
				scroll(sticky, back);
				scrollTo(top, stock);
				expect(sticky.screen()).toEqual(pinned(stock, ...text));
			}
		}
	});

	it("pages or half-pages without a skipped row when the move brings the pin into view, one row at least", () => {
		const doc = conversation();
		// Window rows, a top row with no pin, the move, where it lands, the pinned row, and the first row under the pin.
		const cases = [
			[WINDOW, doc.row(doc.ask2, 3), "page-down", doc.row(doc.second, 3) - 2, "ask-2a", "b3"],
			[4, doc.row(doc.ask1, 3), "half-down", doc.row(doc.first) - 2, "ask-1a", "a0"],
		] as const;
		for (const [windowRows, top, by, lands, text, first] of cases) {
			const { sticky, stock } = pair(doc, { rows: windowRows + 1 });
			scrollTo(top, sticky, stock);
			expect(sticky.screen()).toEqual(stock.screen());
			scroll(sticky, by);
			scrollTo(lands, stock);
			expect({ by, frame: sticky.screen() }).toEqual({ by, frame: pinned(stock, text) });
			expect(sticky.screen()[2]).toBe(first);
		}
		// Four window rows at the tail: the pin over two of the four transcript rows, so a page up is one row.
		const { sticky, stock } = pair(doc, { rows: 5 });
		const tail = doc.lines.length - 4;
		for (const by of ["page-up", "half-up"] as const) {
			scrollTo(tail, sticky);
			scroll(sticky, by);
			scrollTo(tail - 1, stock);
			expect({ by, frame: sticky.screen() }).toEqual({ by, frame: pinned(stock, "ask-2a") });
		}
	});

	it("copies the row shown under the pin, folded or unfolded, never the row it covers nor the bar", () => {
		const doc = conversation();
		const { sticky, stock, copied } = pair(doc);
		scrollTo(doc.row(doc.second, 7), sticky, stock);
		// A drag along the bar, left of its words: the press unfolds the pin; nothing is selected or copied there.
		click(sticky, 1, 0, 5);
		expect(sticky.screen()).toEqual(pinned(stock, ...OPEN_ASK2));
		expect(sticky.backend.copySelection()).toBe(false);
		expect(copied).toEqual([]);
		expect(sticky.screen()[4]).toBe("b11"); // b7 to b10 are under the unfolded pin
		click(sticky, 4, 0, 5);
		expect(copied).toEqual(["b11"]);
		click(sticky, 0); // folded again
		expect(sticky.screen()[2]).toBe("b9"); // b7 and b8 are under the pin
		click(sticky, 2, 0, 5);
		expect(copied).toEqual(["b11", "b9"]);
	});

	it("selects on a click the row drawn under the pin, and nothing on the pin's own rows", () => {
		const selected: string[] = [];
		const answer: Item = { ...block("a", 12), role: "test.hits-caret", onSelect: item => selected.push(item) };
		const { sticky, stock } = pair(transcript(0, prompt(["Q"]), answer));
		scrollTo(3, sticky, stock);
		const frame = sticky.screen();
		expect(frame).toEqual(pinned(stock, "Q"));
		// The first row under the pin and the last transcript row, then the pin's text row and its bar.
		for (const row of [2, 7, 0, 1]) click(sticky, row);
		expect(selected).toEqual([frame[2], frame[7]]);
	});

	it("reports a block's caret under the pin on the screen row where its row is drawn", () => {
		const { sticky, stock } = pair(transcript(0, prompt(["Q"]), { ...block("a", 12), role: "test.hits-caret" }));
		// A caret shows only with a node focused: the caret's own block, in either terminal.
		for (const term of [sticky, stock]) term.focus(term.surface.main()[1]!);
		expect([sticky.screen()[8], stock.screen()[8]]).toEqual(["a11", "a11"]); // the caret's row, last on screen
		expect(sticky.cursor()).toEqual({ row: 8, col: 3 });
		expect(sticky.cursor()).toEqual(stock.cursor());
	});

	it("lands by the Next word or key on the next prompt's landing row, pinned there; else it follows the tail", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		const start = doc.row(doc.first, 2); // a2 on top: ask-1 pinned
		scrollTo(start, sticky);
		click(sticky, 0); // unfolded: the bar is the pin's last row
		// The press does it, before the release.
		const col = wordCol(sticky, 3, "Next");
		mouse(sticky, "press", 3, col);
		scrollTo(doc.landing(doc.ask2), stock);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		expect(sticky.screen()[2]).toBe("b0"); // a trailing blank of ask-2 and the separator are under the pin
		expect(sticky.backend.following).toBe(false);
		mouse(sticky, "release", 3, col);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		// The key lands on the same row.
		scrollTo(start, sticky);
		scroll(sticky, "next-prompt");
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		// A one-row last answer: the landing row of the last prompt lies past the top of the last window.
		const last = transcript(0, block("z", 3), ask("ask-1a"), block("a", 10), ask("ask-2a"), block("b", 1));
		const tail = pair(last);
		scrollTo(8, tail.sticky); // a2 on top: ask-1 pinned
		click(tail.sticky, 1, wordCol(tail.sticky, 1, "Next"));
		expect(tail.sticky.backend.following).toBe(true);
		// The stock frame, still at its tail: ask-2's block is five rows down, so the pin still governs.
		expect(tail.stock.screen().slice(5, -1)).toEqual(["", "ask-2a", "", "b0"]);
		expect(tail.sticky.screen()).toEqual(pinned(tail.stock, "ask-1a"));
	});

	it("jumps by the Prev word or key to the prompt before the pinned one; at the first, it shows the prompt", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		const [own, earlier] = [doc.landing(doc.ask2), doc.landing(doc.ask1)];
		// Following the tail with ask-2 pinned: first back to its own landing row. The press does it, before the release.
		const col = wordCol(sticky, 1, "Prev");
		mouse(sticky, "press", 1, col);
		scrollTo(own, stock);
		expect(sticky.backend.following).toBe(false);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		mouse(sticky, "release", 1, col);
		expect(sticky.screen()).toEqual(pinned(stock, "ask-2a"));
		// From there by the word, and from the blank row above it by the key: on to ask-1's landing row.
		const byWord = (): void => click(sticky, 1, wordCol(sticky, 1, "Prev"));
		const byKey = (): void => scroll(sticky, "previous-prompt");
		const moves = [
			{ start: own, go: byWord },
			{ start: own - 1, go: byKey },
		];
		for (const { start, go } of moves) {
			scrollTo(start, sticky, stock);
			go();
			scrollTo(earlier, stock);
			expect(sticky.screen()).toEqual(pinned(stock, "ask-1a"));
			expect(sticky.screen()[2]).toBe("a0"); // a trailing blank of ask-1 and the separator are under the pin
		}
		// No prompt before the pinned one: its landing row shows the prompt itself, without a pin.
		const only = ask("only-a", "", "only-b");
		const first = transcript(0, only, block("a", 12));
		const one = pair(first);
		scrollTo(first.landing(only), one.sticky, one.stock);
		expect(one.sticky.screen()).toEqual(pinned(one.stock, "only-a"));
		click(one.sticky, 1, wordCol(one.sticky, 1, "Prev"));
		scrollTo(0, one.stock);
		expect(one.stock.screen().slice(0, 4)).toEqual(["", "only-a", "", "only-b"]);
		expect(one.sticky.screen()).toEqual(one.stock.screen());
	});

	it("Next or Latest on its word changes nothing where it has nowhere to go: frame, following, fold", () => {
		const doc = conversation();
		const { sticky, stock } = pair(doc);
		// Following the tail with ask-2, the last prompt, unfolded: neither word has anywhere to go.
		click(sticky, 0);
		const unfolded = pinned(stock, ...OPEN_ASK2);
		for (const word of ["Next", "Latest"] as const) {
			click(sticky, 3, wordCol(sticky, 3, word));
			expect(sticky.screen()).toEqual(unfolded);
			expect(sticky.backend.following).toBe(true);
		}
		// Scrolled back into ask-2's answer, folded: Next changes nothing there either, nor the following.
		const back = pair(doc);
		scrollTo(doc.row(doc.second, 7), back.sticky, back.stock);
		click(back.sticky, 1, wordCol(back.sticky, 1, "Next"));
		expect(back.sticky.screen()).toEqual(pinned(back.stock, "ask-2a"));
		expect(back.sticky.backend.following).toBe(false);
	});

	it("acts on a press on a word's first or last cell at once; the release adds no toggle, selection or copy", () => {
		const doc = conversation();
		const { sticky, stock, copied } = pair(doc);
		const start = doc.row(doc.first, 2); // a2 on top: ask-1 pinned, its bar on row 1
		// The word, its last cell or its first, the stock's top row after the move, and the pin's text there.
		const moves = [
			{ word: "Next", last: true, top: doc.landing(doc.ask2), text: "ask-2a" },
			{ word: "Prev", last: true, top: doc.landing(doc.ask1), text: "ask-1a" },
			{ word: "Latest", last: false, top: doc.lines.length - WINDOW, text: "ask-2a" },
			{ word: "Latest", last: true, top: doc.lines.length - WINDOW, text: "ask-2a" },
		] as const;
		for (const { word, last, top, text } of moves) {
			scrollTo(start, sticky);
			scrollTo(top, stock);
			const col = wordCol(sticky, 1, word, last);
			mouse(sticky, "press", 1, col);
			expect({ word, last, frame: sticky.screen() }).toEqual({ word, last, frame: pinned(stock, text) });
			expect(sticky.backend.following).toBe(word === "Latest"); // only Latest lands on the tail and follows it
			expect(sticky.backend.copySelection()).toBe(false);
			expect(copied).toEqual([]);
			mouse(sticky, "release", 1, col);
			expect(sticky.screen()).toEqual(pinned(stock, text));
		}
	});

	it("draws no pin where a two-row span would leave no transcript row: every row stays reachable", () => {
		const answer = block("a", 8);
		const doc = transcript(0, prompt([TALL, ""]), answer);
		const { sticky, stock } = pair(doc, { rows: 5 });
		const seen = new Set<string>();
		for (let top = 0; top <= doc.lines.length - 4; top++) {
			scrollTo(top, sticky, stock);
			expect({ top, frame: sticky.screen() }).toEqual({ top, frame: stock.screen() });
			for (const row of sticky.screen()) if (answer.lines.includes(row)) seen.add(row);
		}
		expect(answer.lines.filter(row => !seen.has(row))).toEqual([]);
	});

	it("keeps a two-row span whole in the pin, and draws none that would cover the next prompt", () => {
		const next = LATER[1];
		const doc = transcript(0, prompt([TALL, ""]), block("a", 5), next, block("b", 8));
		const { sticky, stock } = pair(doc, { rows: 8 });
		// Two rows before the next prompt at most: the span's two rows, then the bar, so P1 is the first row under it.
		for (const top of [1, 2, 3, 4, 5]) {
			scrollTo(top, sticky, stock);
			const frame = top === 5 ? stock.screen() : pinned(stock, "", ""); // one row further: no pin
			expect({ top, frame: sticky.screen() }).toEqual({ top, frame });
			if (top === 1) expect(sticky.rows()[0]).toContain(TALL); // the span's first row, whole
		}
	});

	it("shows an accepted search result under the pin, mid-answer, near the tail, or in a window the closing bar grows", () => {
		// The document, the terminal, and the accepted line; the pin shows the document's first row. With no dock the
		// closing bar gives the window its row back: three rows while the bar is open, four after.
		const cases = [
			{ doc: transcript(0, LATER[0], block("a", 20)), options: { rows: 8 }, line: "a7" },
			{ doc: transcript(0, ...NEAR_TAIL), options: {}, line: "a12" },
			{ doc: transcript(0, prompt(["Q"]), block("a", 20)), options: { rows: 4, dock: "none" }, line: "a7" },
		] as const;
		for (const { doc, options, line } of cases) {
			const { sticky, stock } = pair(doc, options);
			scrollTo(0, sticky, stock); // from the top of the transcript, far from the match
			for (const term of [sticky, stock]) {
				term.backend.openSearch();
				term.paste(line);
				term.press("ctrl+enter");
			}
			// Without the option the match is the window's top row, at the tail the row below it: a pin would cover it.
			expect(stock.screen().slice(0, 2)).toContain(line);
			// With it the window starts two rows higher: the match is the first row under the pin.
			scrollTo(doc.lines.indexOf(line) - 2, stock);
			expect({ line, frame: sticky.screen() }).toEqual({ line, frame: pinned(stock, doc.lines[0]!) });
			expect(sticky.backend.following).toBe(false);
		}
	});

	it("lands a prompt move as without the option where no window can pin its target", () => {
		// The target prompt's text ends below the top row of the last window.
		const doc = transcript(0, LATER[0], block("a", 20), prompt(["P0", "P1", "P2", "P3", "P4"]), block("b", 3));
		const { sticky, stock } = pair(doc, { rows: 7 });
		scrollTo(5, sticky, stock);
		expect(sticky.screen()).toEqual(pinned(stock, "Q1"));
		scroll(sticky, "next-prompt");
		scroll(stock, "next-prompt");
		expect(sticky.backend.following).toBe(false);
		expect(sticky.screen()).toEqual(stock.screen());
		expect(stock.screen().slice(0, 5)).toEqual(["P0", "P1", "P2", "P3", "P4"]);
	});

	it("shows a keyboard selection's new row under the pin, moving up or down, and copies its rows", () => {
		const doc = transcript(0, LATER[0], block("a", 20), LATER[1], block("b", 20));
		const { sticky, stock, copied } = pair(doc, { rows: 10 });
		scrollTo(22, sticky, stock); // a19 on top: the selection starts there
		mouse(sticky, "press", 0, 2);
		mouse(sticky, "release", 0, 0);
		sticky.backend.extendSelection("up");
		sticky.render();
		scrollTo(19, stock);
		expect(sticky.screen()).toEqual(pinned(stock, "Q1"));
		sticky.backend.copySelection();
		expect(copied.pop()).toBe("a18\na19"); // after the click's own copy of its cell
		// Down in a three-row window, scrollbar on: it advances one row, not two, so the pin leaves the new row in sight.
		const small = pair(transcript(0, ...NEAR_TAIL), { rows: 4, scrollbar: () => true });
		scrollTo(4, small.sticky); // a5 is the one row under the pin
		click(small.sticky, 2, 0, 1);
		small.sticky.backend.extendSelection("down");
		small.sticky.render();
		expect(small.sticky.screen().map(noScrollbar)).toEqual(["Q", expect.stringMatching(BAR_ROW), "a6", "> prompt"]);
		small.sticky.backend.copySelection();
		expect(small.copied.pop()).toBe("a5\na6");
		// Up from the tail: the window stops following it, two rows above the row the selection moved to.
		const tail = pair(transcript(0, ...NEAR_TAIL));
		click(tail.sticky, 2, 1, 0); // Q2 is the first row under the pin
		tail.sticky.backend.extendSelection("up");
		tail.sticky.render();
		scrollTo(11, tail.stock);
		expect(tail.sticky.backend.following).toBe(false);
		expect(tail.sticky.screen()).toEqual(pinned(tail.stock, "Q"));
		tail.sticky.backend.copySelection();
		expect(tail.copied.pop()).toBe("a12\nQ2");
	});

	it("draws the rule alone where the window is too narrow for the words, and it still unfolds the prompt", () => {
		const doc = transcript(0, LATER[0], block("a", 20));
		// The words need 24 columns: a rule cell, the words with a dot between and a space at each end, a rule cell.
		const narrow = pair(doc, { columns: 23 });
		scrollTo(6, narrow.sticky, narrow.stock);
		expect(narrow.sticky.screen().slice(0, 2)).toEqual(["Q1", "─".repeat(23)]);
		click(narrow.sticky, 1, 5);
		expect(narrow.sticky.screen()).toEqual(["Q1", "Q2", "Q3", "─".repeat(23), ...narrow.stock.screen().slice(4)]);
		const wide = pair(doc, { columns: 24 });
		scrollTo(6, wide.sticky);
		expect(wide.sticky.screen()[1]).toMatch(/^─ (?=.*Prev)(?=.*Next)(?=.*Latest).* ─$/);
	});

	it("dims Next without a later prompt and Latest at the tail; Prev is never dim", () => {
		const doc = transcript(0, LATER[0], block("a", 20), LATER[1], block("b", 20));
		const { sticky } = pair(doc, { theme: TAGGED });
		// A later prompt, off the tail: all three live.
		scrollTo(6, sticky);
		expect(WORDS.map(word => sticky.rows()[1]!.includes(paint("33", word)))).toEqual([false, false, false]);
		scrollTo(doc.lines.length - WINDOW, sticky);
		expect(WORDS.map(word => sticky.rows()[1]!.includes(paint("33", word)))).toEqual([false, true, true]);
		// Off the tail with no later prompt: only Next is dim.
		const { sticky: last } = pair(transcript(0, LATER[0], block("a", 20)), { theme: TAGGED });
		scrollTo(6, last);
		expect(WORDS.map(word => last.rows()[1]!.includes(paint("33", word)))).toEqual([false, true, false]);
	});

	it("pins the row the prompt's painter keeps in one row: the question under a badge, never the badge", () => {
		const doc = transcript(0, { ...prompt([]), role: "test.badge-prompt" }, block("a", 25));
		const { sticky } = pair(doc, { rows: 11 });
		// Following the tail: folded, then unfolded to the row after the question. The badge is never in the pin.
		expect(sticky.screen().slice(0, 3)).toEqual(["question", expect.stringMatching(BAR_ROW), "a17"]);
		click(sticky, 0);
		expect(sticky.screen().slice(0, 4)).toEqual(["question", "more", expect.stringMatching(BAR_ROW), "a18"]);
		expect(sticky.screen()).not.toContain("badge");
		scrollTo(0, sticky); // at the transcript's start the block paints whole
		expect(sticky.screen().slice(0, 5)).toEqual(["badge", "question", "more", "", "a0"]);
	});
});
