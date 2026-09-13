# Studio Code Colour Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** JSON that Studio prints reads as code — keys, strings, numbers, booleans and nulls in distinct colours in both themes — and the API Reference colours a status code by its class instead of printing every one in white.

**Architecture:** One token layer (`--senly-code-*`) defines the palette per theme, so nothing downstream hardcodes a hex. A pure tokenizer splits a JSON string into spans; a `JsonCode` component renders them. Each JSON surface swaps its `<pre>{json}</pre>` for that component. The reference is a third-party render tree (Fumadocs), so a small effect tags status elements with `data-status-class` and CSS colours them from the same token layer.

**Tech Stack:** TypeScript, React 19, CSS custom properties, vitest.

**Spec:** none — this is a two-surface visual change; the reasoning lives here.

## Global Constraints

- Palette is One Dark Pro for the dark theme and One Light for the light theme, quoted exactly in Task 1. No other file may contain a code colour literal.
- Contrast: every token colour must clear 4.5:1 against its surface in both themes. A "pretty" colour that fails is wrong.
- No syntax-highlighting dependency. JSON is the only grammar Studio prints, and it tokenizes in ~60 lines.
  - **Amended 2026-09-13 by `docs/superpowers/plans/2026-09-12-studio-sql-console.md`.** The SQL console adds CodeMirror 6, so this rule now reads: no highlighting dependency _for printed values_. `json-tokens.ts` remains the only highlighter for cells, popovers and the reference — nothing there gains a dependency. The console is a different problem: it is an editor, not a printer, and it needs a real SQL grammar, bracket matching and schema-aware completion, none of which a ~60-line scanner can give. Monaco was rejected on the same premise this rule was written from — the shell boots in under two seconds and Monaco is ~3MB plus worker plumbing — while the seven CodeMirror packages measure 395 KB raw / 128 KB gzipped and load only when the console mounts, so the shell's boot path pays nothing. `sql-formatter` rides along for ⌘⇧F at 20.0 KB gzipped, imported as `formatDialect` + `postgresql` rather than through its all-dialect barrel (76.5 KB).
- The tokenizer never parses — it must render malformed JSON unchanged rather than throw. Studio prints values it did not produce.
- Tests run from `packages/studio` with `bunx vitest run --config ../../vitest.config.ts`.
- `bunx oxfmt` and `bunx oxlint src` clean before each commit; commits are atomic `feat(studio):`.

---

### Task 1: Token layer, tokenizer, component (shared — must land first)

**Files:**

- Create: `packages/studio/ui/src/components/json-code.ts` — tokenizer
- Create: `packages/studio/ui/src/components/json-code.tsx` — component
- Create: `packages/studio/ui/src/components/json-code.css` — palette + spans
- Test: `packages/studio/ui/tests/json-code.test.ts`

**Interfaces:**

- Produces:
  - `type JsonTokenKind = "key" | "string" | "number" | "boolean" | "null" | "punctuation" | "plain"`
  - `tokenizeJson(source: string): { kind: JsonTokenKind; text: string }[]`
  - `<JsonCode value={string} className?={string} />` → `<code class="senly-json">` of `<span class="senly-json__<kind>">`
  - CSS variables `--senly-code-key|string|number|boolean|null|punctuation`, defined light by default and overridden under `[data-senly-theme="dark"]`

- [x] **Step 1: Write the failing test** — behaviour, boundaries, and the malformed case

```ts
import { describe, expect, it } from "vitest";

import { tokenizeJson } from "../src/components/json-code";

const kinds = (source: string) =>
	tokenizeJson(source)
		.filter((token) => token.text.trim().length > 0)
		.map((token) => `${token.kind}:${token.text}`);

describe("tokenizeJson", () => {
	it("separates a key from a string value", () => {
		expect(kinds('{"plan":"growth"}')).toEqual([
			"punctuation:{",
			'key:"plan"',
			"punctuation::",
			'string:"growth"',
			"punctuation:}",
		]);
	});

	it("tells numbers, booleans and null apart", () => {
		expect(kinds('{"a":12.5,"b":true,"c":null}')).toEqual([
			"punctuation:{",
			'key:"a"',
			"punctuation::",
			"number:12.5",
			"punctuation:,",
			'key:"b"',
			"punctuation::",
			"boolean:true",
			"punctuation:,",
			'key:"c"',
			"punctuation::",
			"null:null",
			"punctuation:}",
		]);
	});

	it("keeps a quote inside a string out of the token boundary", () => {
		expect(kinds('{"note":"say \\"hi\\""}')).toEqual([
			"punctuation:{",
			'key:"note"',
			"punctuation::",
			'string:"say \\"hi\\""',
			"punctuation:}",
		]);
	});

	it("treats a string inside an array as a value, not a key", () => {
		expect(kinds('["a"]')).toEqual([
			"punctuation:[",
			'string:"a"',
			"punctuation:]",
		]);
	});

	it("returns malformed input unchanged rather than throwing", () => {
		expect(
			tokenizeJson('{"a": ')
				.map((t) => t.text)
				.join(""),
		).toBe('{"a": ');
	});

	it("round-trips: concatenating tokens reproduces the source", () => {
		const source = JSON.stringify(
			{ a: [1, true, null, "x"], b: { c: "d" } },
			null,
			2,
		);
		expect(
			tokenizeJson(source)
				.map((t) => t.text)
				.join(""),
		).toBe(source);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/json-code.test.ts`
Expected: FAIL — module not found.

- [x] **Step 3: Implement the tokenizer**

A single scanner. A string token is a key when the next non-space character is `:` — that is the only rule that distinguishes the two, and it is why this is a scanner rather than a set of regexes.

```ts
export type JsonTokenKind =
	"key" | "string" | "number" | "boolean" | "null" | "punctuation" | "plain";

export type JsonToken = { kind: JsonTokenKind; text: string };

const WORDS: Record<string, JsonTokenKind> = {
	true: "boolean",
	false: "boolean",
	null: "null",
};

/**
 * Scans, never parses. Studio prints values it did not produce — a merchant's
 * metadata column, a driver's error body — so malformed input must come back
 * as plain text, not an exception. Concatenating the tokens always reproduces
 * the source exactly; the test pins that.
 */
export const tokenizeJson = (source: string): JsonToken[] => {
	const tokens: JsonToken[] = [];
	let index = 0;

	const peekIsColon = (from: number): boolean => {
		let cursor = from;
		while (cursor < source.length && /\s/.test(source[cursor] ?? "")) cursor++;
		return source[cursor] === ":";
	};

	while (index < source.length) {
		const char = source[index] ?? "";

		if (char === '"') {
			let cursor = index + 1;
			while (cursor < source.length) {
				if (source[cursor] === "\\") {
					cursor += 2;
					continue;
				}
				if (source[cursor] === '"') break;
				cursor++;
			}
			const end = Math.min(cursor + 1, source.length);
			const text = source.slice(index, end);
			tokens.push({ kind: peekIsColon(end) ? "key" : "string", text });
			index = end;
			continue;
		}

		if (/[{}[\],:]/.test(char)) {
			tokens.push({ kind: "punctuation", text: char });
			index += 1;
			continue;
		}

		if (/[-\d]/.test(char)) {
			const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(source.slice(index));
			if (match !== null) {
				tokens.push({ kind: "number", text: match[0] });
				index += match[0].length;
				continue;
			}
		}

		const word = /^(true|false|null)/.exec(source.slice(index));
		if (word !== null) {
			tokens.push({ kind: WORDS[word[0]] ?? "plain", text: word[0] });
			index += word[0].length;
			continue;
		}

		const run = /^[^"{}[\],:\s-]+|^\s+|^./.exec(source.slice(index));
		const text = run?.[0] ?? char;
		tokens.push({ kind: "plain", text });
		index += text.length;
	}

	return tokens;
};
```

- [x] **Step 4: Implement the component**

```tsx
import type { ReactElement } from "react";

import { tokenizeJson } from "./json-code";

import "./json-code.css";

export const JsonCode = ({
	value,
	className,
}: {
	value: string;
	className?: string;
}): ReactElement => (
	<code
		className={
			className === undefined ? "senly-json" : `senly-json ${className}`
		}
	>
		{tokenizeJson(value).map((token, index) => {
			if (token.kind === "plain") return token.text;
			return (
				// Tokens are positional; the index is the identity.
				<span key={index} className={`senly-json__${token.kind}`}>
					{token.text}
				</span>
			);
		})}
	</code>
);
```

- [x] **Step 5: Implement the palette**

One Dark Pro's editor colours, and One Light's for the light theme. Both sets are quoted from the published themes; nothing else in the tree may define a code colour.

```css
/*
 * One Light / One Dark Pro, the two halves of the same family, so a reader
 * switching themes sees the same grammar in the same roles: keys red-ish,
 * strings green, numbers amber, keywords purple.
 */
.senly-json {
	--senly-code-key: #e45649;
	--senly-code-string: #50a14f;
	--senly-code-number: #986801;
	--senly-code-boolean: #a626a4;
	--senly-code-null: #a626a4;
	--senly-code-punctuation: #8b8b95;

	display: block;
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-size: 12px;
	line-height: 18px;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

[data-senly-theme="dark"] .senly-json {
	--senly-code-key: #e06c75;
	--senly-code-string: #98c379;
	--senly-code-number: #d19a66;
	--senly-code-boolean: #c678dd;
	--senly-code-null: #c678dd;
	--senly-code-punctuation: #7f848e;
}

.senly-json__key {
	color: var(--senly-code-key);
}
.senly-json__string {
	color: var(--senly-code-string);
}
.senly-json__number {
	color: var(--senly-code-number);
}
.senly-json__boolean {
	color: var(--senly-code-boolean);
}
.senly-json__null {
	color: var(--senly-code-null);
	font-style: italic;
}
.senly-json__punctuation {
	color: var(--senly-code-punctuation);
}
```

- [x] **Step 6: Run the tests**

Run: same as Step 2. Expected: 6 passed.

- [x] **Step 7: Commit**

```bash
git add packages/studio/ui/src/components/json-code.* packages/studio/ui/tests/json-code.test.ts
git commit -m "feat(studio): colour json with a one-dark-pro token layer"
```

---

### Task 2: Customer metadata

**Files:**

- Modify: `packages/studio/ui/src/routes/customers/detail.tsx:207-209`
- Modify: `packages/studio/ui/src/routes/customers/domain.css` — `.domain-metadata__json`

**Interfaces:**

- Consumes: `JsonCode` from Task 1.

- [x] Replace `<pre className="domain-metadata__json">{json}</pre>` with `<pre className="domain-metadata__json" data-expanded={expanded}><JsonCode value={json} /></pre>`.
- [x] Keep the collapse behaviour and `data-expanded` exactly as they are — this task changes colour, not layout.
- [x] Drop any `color` declaration on `.domain-metadata__json` so the token layer owns it.
- [x] Verify in the browser at `/customers/<id>` in **both** themes; the metadata block shows coloured keys and values.
- [x] Commit: `feat(studio): colour the customer metadata block`

---

### Task 3: Database cell JSON

**Files:**

- Modify: `packages/studio/ui/src/components/cell-value.tsx` — the `StructuredCell` popover body
- Modify: `packages/studio/ui/src/components/cell-value.css`

**Interfaces:**

- Consumes: `JsonCode` from Task 1.

- [x] The popover's pretty JSON renders through `JsonCode`. The collapsed grid preview stays plain text — a single dense line of colour in a table row is noise, and the cell is 32px tall.
- [x] The copy button still copies the raw `pretty` string, not the DOM text.
- [x] Verify at `/database/customers` on a row with a `metadata` value, in both themes.
- [x] Commit: `feat(studio): colour json in the database cell popover`

---

### Task 4: Reference status codes

**Files:**

- Modify: `packages/studio/reference/src/app.tsx` — tag status elements after render
- Modify: `packages/studio/reference/src/styles.css` — colour by class

**Interfaces:**

- Consumes: the same palette idea, its own copy of the variables (separate app, separate bundle).

Fumadocs renders two kinds of status element and neither carries the code in a
styleable attribute the same way:

- **Response tabs**: `button[role="tab"][aria-controls$="-content-200"]` — the code _is_ in an attribute, so CSS alone suffices.
- **Response Body accordion**: `button` whose text node is the code, with no hook at all.

- [x] Add an effect that scans the rendered document for both shapes, reads the three-digit code, and sets `data-status-class="2xx" | "3xx" | "4xx" | "5xx"`. Re-run it on route change; a `MutationObserver` on the content root is acceptable and is the honest way to hook a render tree you do not own.
- [x] Colour from `data-status-class`: 2xx green, 3xx blue, 4xx amber, 5xx red — the same four hues the sidebar already uses for HTTP methods, so a reader learns one mapping.
- [x] The active tab keeps its underline; colour is added, not substituted.
- [x] Verify on an operation with mixed codes (`GET /agents/identities` has 200, 429, 500) in both themes.
- [x] Commit: `feat(studio): colour reference status codes by class`

---

### Task 5: Verification

- [x] `cd packages/studio && bunx vitest run --config ../../vitest.config.ts` — all pass
- [x] `bun run lint`, `bun run typecheck`, `bun run build` — clean
- [x] Screenshot both themes on: customer detail, database cell popover, reference operation
- [x] Contrast check each token colour against its surface; anything under 4.5:1 gets darkened in the light theme or lightened in the dark one

**Outcome.** Tests 95 passed / 29 skipped across 17 files; `bun run lint` clean
(pre-existing `anti-slop` warnings only), `bun run check-types` and
`bun run build` clean. `bun run typecheck` is a no-op here — the root
`tsconfig.json` carries no project references, so `tsc --build --force` has
nothing to build; `check-types` is the turbo task that actually runs `tsc` per
package.

The contrast check found the light palette failing. JSON renders on two
surfaces, `--senly-color-background` (`#f7f7f8`, metadata block) and
`--senly-color-muted` (`#f0f0f2`, cell popover), and the published One Light
hues measured 3.22 (key), 2.82 (string), 4.28 (number) and 2.96 (punctuation)
against the worse of the two. One Dark Pro cleared it everywhere except
punctuation, which measured 4.27 on the dark popover (`#212126`).

Retuned in `json-code.css`, hue angles kept and only lightness dropped:
`key #e45649 → #cd2d1e` (4.62), `string #50a14f → #3c793c` (4.62),
`number #986801 → #916301` (4.63); the purple literal already cleared at 5.37.
Punctuation is quiet text rather than a grammar colour, so both themes now
borrow `--senly-color-muted-foreground` (5.50 light, 6.41 dark) and the dark
block no longer overrides it.

The reference's own status palette needed no change: its `oklch(50% …)` light
values measure 4.81–5.58 against the Fumadocs light surfaces
(`#f5f5f5`/`#f2f2f2`/`#ededed`) and the dark values 5.57–9.30 against
`#121212`/`#191919`/`#212121`.

Verified in the browser against the fixture connector: customer detail
(`/customers/cus_…f4267`) and the database cell popover
(`/database/customers`) in both themes, and `GET /agents/identities` in the
reference — 200 green, 429 amber, 500 red in both the response tabs and the
Response Body accordion, in both themes.
