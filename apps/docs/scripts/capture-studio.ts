/**
 * Captures the /studio page screenshots from the built in-browser demo.
 *
 *   bun run capture:studio [baseUrl] [--only=hero,sql] [--chromium=/usr/bin/chromium]
 *
 * Serve the production docs build first; baseUrl defaults to http://127.0.0.1:4410.
 * Each shot is the full 1440x900 Studio window at a device pixel ratio of 2, saved as WebP.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium, type Page } from "playwright-core";

const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
const QUALITY = 82;
const READY_TIMEOUT = 60_000;
const OUT_DIR = fileURLToPath(
	new URL("../public/studio/shots", import.meta.url),
);

const SQL = `SELECT c.first_name || ' ' || coalesce(c.last_name, '') AS customer,
       count(*) AS invoices,
       round(sum(i.amount_paid) / 100.0, 2) AS paid,
       round(coalesce(sum(i.amount_due) FILTER (WHERE i.status = 'OPEN'), 0) / 100.0, 2) AS open_balance,
       to_char(max(i.created_at), 'YYYY-MM-DD') AS last_invoice
FROM customers c
JOIN invoices i ON i.customer_id = c.id
GROUP BY c.id, c.first_name, c.last_name
ORDER BY paid DESC, open_balance DESC;`;

interface ShotPlan {
	/** Path under the base URL. */
	path: string;
	/** Visible text that only renders once the page's real data has loaded. */
	ready: string[];
	/** Runs after `ready`, for shots that need an interaction before capture. */
	act?: (page: Page) => Promise<void>;
}

const app = (route: string): string => `/studio/app/#${route}`;

const PLANS: Record<string, ShotPlan> = {
	hero: {
		path: app("/customers"),
		ready: ["Create customer", "terry.omondi39@jamiipay.test"],
	},
	customers: {
		// Esther Ilako has an active subscription, three invoices and two payment intents in the demo seed.
		path: app("/customers/cus_01996aa4-a880-7004-880d-f763eb2a913e"),
		ready: ["Esther Ilako", "Active", "INV-1064", "INV-1008", "pi_019a…8b25"],
	},
	database: {
		path: app("/database/customers"),
		ready: [
			"phone_number",
			"+254710274042",
			"01994f2d-6880-7002-b475-f597ccb29bc4",
		],
	},
	sql: {
		path: app(`/database/console?sql=${encodeURIComponent(SQL)}`),
		ready: ["Nothing has run yet. Results appear here."],
		act: async (page) => {
			// A DOM click leaves no hover state on the Run button.
			await page
				.getByRole("button", { name: "Run", exact: true })
				.evaluate((el) => {
					(el as HTMLButtonElement).click();
				});
			await page
				.getByText(/^\d+ rows$/)
				.first()
				.waitFor({ timeout: READY_TIMEOUT });
			await page.getByText("open_balance", { exact: true }).first().waitFor();
		},
	},
	webhooks: {
		path: app("/webhooks?view=deliveries"),
		ready: [
			"Pause live deliveries",
			"subscription.updated",
			"hooks.acme.test/senly/primary",
		],
	},
	usage: {
		// The "API calls" meter, the busiest one: its daily usage chart, recent events and price.
		path: app("/meters/mtr_0195b7ee-4280-7000-b404-2513ddc17869"),
		ready: [
			"API calls",
			"Total quantity per day",
			"Busiest day",
			"Recent events",
			"route=/v1/payment_intents",
		],
	},
	reference: {
		path: "/studio/reference/#op=createcustomer",
		ready: ["Create a customer", "Request Body", "TypeScript Definitions"],
		act: async (page) => {
			// The sidebar opens at its top; scroll it, as a reader would, so the open operation's group starts the list.
			await page
				.locator('a[aria-current="page"][href="#op=createcustomer"]')
				.evaluate((link) => {
					let list = link.parentElement;
					while (
						list &&
						!(
							list.scrollHeight > list.clientHeight &&
							getComputedStyle(list).overflowY === "auto"
						)
					) {
						list = list.parentElement;
					}
					if (!list)
						throw new Error("No scrollable sidebar around the open operation");
					// Each tag group is a section with an h2 heading; start the list at the open operation's group.
					const heading = link.closest("section")?.querySelector("h2") ?? link;
					const offset =
						heading.getBoundingClientRect().top -
						list.getBoundingClientRect().top;
					list.scrollTop += offset - 12;
				});
		},
	},
};

/** Hides the pointer and text caret; focus rings go by blurring before capture. */
const HIDE_POINTER_CSS = `*, *::before, *::after { cursor: none !important; caret-color: transparent !important; }`;

async function waitForReady(page: Page, plan: ShotPlan): Promise<void> {
	for (const text of plan.ready) {
		await page
			.getByText(text, { exact: false })
			.first()
			.waitFor({ state: "visible", timeout: READY_TIMEOUT });
	}
	await plan.act?.(page);
	await page.waitForFunction(
		() => {
			const visible = (el: Element) => {
				const box = el.getBoundingClientRect();
				return box.width > 0 && box.height > 0;
			};
			const pending = document.querySelectorAll(
				'[class*="skeleton"], [data-slot="skeleton"], [aria-busy="true"]',
			);
			return ![...pending].some(visible);
		},
		undefined,
		{ timeout: READY_TIMEOUT },
	);
	const failed = page.getByRole("button", { name: /^(Retry|Try again)$/ });
	if (await failed.count())
		throw new Error(`${plan.path} rendered an error state`);
	await page.evaluate(async () => {
		await document.fonts.ready;
		(document.activeElement as HTMLElement | null)?.blur?.();
		await new Promise<void>((done) =>
			requestAnimationFrame(() => requestAnimationFrame(() => done())),
		);
	});
	// Lets entry transitions and late layout settle.
	await page.waitForTimeout(600);
}

/** Reads the canvas size from a WebP header (VP8, VP8L or VP8X). */
function webpSize(buf: Buffer): { width: number; height: number } {
	const chunk = buf.toString("ascii", 12, 16);
	if (chunk === "VP8 ") {
		return {
			width: buf.readUInt16LE(26) & 0x3fff,
			height: buf.readUInt16LE(28) & 0x3fff,
		};
	}
	if (chunk === "VP8L") {
		const bits = buf.readUInt32LE(21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}
	if (chunk === "VP8X") {
		return {
			width: buf.readUIntLE(24, 3) + 1,
			height: buf.readUIntLE(27, 3) + 1,
		};
	}
	throw new Error(`Not a WebP image (chunk ${chunk})`);
}

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		args: process.argv.slice(2),
		allowPositionals: true,
		options: {
			only: { type: "string" },
			chromium: { type: "string", default: "/usr/bin/chromium" },
		},
	});
	const base = (positionals[0] ?? "http://127.0.0.1:4410").replace(/\/$/, "");
	const names = values.only
		? values.only.split(",").map((name) => name.trim())
		: Object.keys(PLANS);
	const unknown = names.filter((name) => !(name in PLANS));
	if (unknown.length) throw new Error(`Unknown shot(s): ${unknown.join(", ")}`);

	// A throwaway profile gives every run the demo's fresh seed data; it stays out of /tmp.
	const profile = join(
		homedir(),
		".cache",
		`senly-capture-studio-${process.pid}`,
	);
	await mkdir(OUT_DIR, { recursive: true });
	const context = await chromium.launchPersistentContext(profile, {
		executablePath: values.chromium,
		headless: true,
		viewport: VIEWPORT,
		deviceScaleFactor: SCALE,
		colorScheme: "light",
		reducedMotion: "reduce",
	});
	try {
		await context.addInitScript(
			({ css }) => {
				localStorage.setItem("senly-studio.theme", "light");
				const style = document.createElement("style");
				style.textContent = css;
				document.addEventListener("DOMContentLoaded", () =>
					document.head.append(style),
				);
			},
			{ css: HIDE_POINTER_CSS },
		);
		for (const name of names) {
			const plan = PLANS[name];
			if (!plan) throw new Error(`Unknown shot: ${name}`);
			const page = await context.newPage();
			try {
				await page.goto(base + plan.path, { waitUntil: "load" });
				await waitForReady(page, plan);
				const isDark = await page.evaluate(() =>
					document.documentElement.classList.contains("dark"),
				);
				if (isDark) throw new Error(`${name} rendered in the dark theme`);
				const cdp = await context.newCDPSession(page);
				const { data } = await cdp.send("Page.captureScreenshot", {
					format: "webp",
					quality: QUALITY,
					// Without a scaled clip, Chromium returns CSS pixels despite the emulated pixel ratio.
					clip: { x: 0, y: 0, ...VIEWPORT, scale: SCALE },
				});
				const image = Buffer.from(data, "base64");
				const size = webpSize(image);
				const expected = {
					width: VIEWPORT.width * SCALE,
					height: VIEWPORT.height * SCALE,
				};
				if (size.width !== expected.width || size.height !== expected.height) {
					throw new Error(
						`${name} is ${size.width}x${size.height}, expected ${expected.width}x${expected.height}`,
					);
				}
				const file = join(OUT_DIR, `${name}.webp`);
				await writeFile(file, image);
				console.log(
					`${name.padEnd(10)} ${size.width}x${size.height} ${(image.length / 1024).toFixed(0)} KB`,
				);
			} finally {
				await page.close();
			}
		}
	} finally {
		await context.close();
		await rm(profile, { recursive: true, force: true });
	}
}

await main();
