import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
       i.currency,
       count(*) AS invoices,
       round(sum(i.amount_paid) / 100.0, 2) AS paid,
       round(coalesce(sum(i.amount_due) FILTER (WHERE i.status = 'OPEN'), 0) / 100.0, 2) AS open_balance,
       to_char(max(i.created_at), 'YYYY-MM-DD') AS last_invoice
FROM customers c
JOIN invoices i ON i.customer_id = c.id
GROUP BY c.id, c.first_name, c.last_name, i.currency
ORDER BY i.currency, paid DESC, open_balance DESC, c.id;`;

const MOBILE_SQL = `SELECT c.first_name AS customer,
       i.currency, count(*) AS invoices
FROM customers c
JOIN invoices i ON i.customer_id = c.id
GROUP BY c.id, c.first_name, i.currency
ORDER BY invoices DESC, c.id
LIMIT 2;`;

interface ShotPlan {
	path: string;
	viewport?: ImageSize;
	ready: string[];
	act?: (page: Page) => Promise<void>;
}

const app = (route: string): string => `/studio/app/index.html#${route}`;

const DESKTOP = {
	hero: {
		path: app("/customers"),
		ready: ["Create customer", "sam.ortega39@vervecloud.test"],
	},
	customers: {
		path: app("/customers/cus_01996aa4-a880-7004-880d-f763eb2a913e"),
		ready: ["Hannah Ito", "Active", "INV-1064", "INV-1008"],
	},
	jobs: {
		path: app("/jobs"),
		ready: ["Throughput", "Queues", "Webhook", "Subscription"],
	},
	database: {
		path: app("/database/customers"),
		ready: [
			"phone_number",
			"alice.alder0@acme.test",
			"01994f2d-6880-7002-b475-f597ccb29bc4",
		],
	},
	sql: {
		path: app(`/database/console?sql=${encodeURIComponent(SQL)}`),
		ready: ["Nothing has run yet. Results appear here."],
		act: async (page) => {
			await page
				.getByRole("button", { name: "Run", exact: true })
				.evaluate((el) => {
					if (el instanceof HTMLElement) el.click();
				});
			await page
				.getByText(/^\d+ rows$/)
				.first()
				.waitFor({ timeout: READY_TIMEOUT });
			await page.getByText("customer", { exact: true }).first().waitFor();
		},
	},
	webhooks: {
		path: app("/webhooks?view=deliveries"),
		ready: ["Pause live deliveries", "subscription.updated"],
	},
	usage: {
		path: app("/meters/mtr_0195b7ee-4280-7000-b404-2513ddc17869"),
		ready: [
			"API calls",
			"Total quantity per day",
			"Busiest day",
			"Usage events",
			"route=/v1/payment_intents",
		],
	},
	reference: {
		path: "/studio/reference/index.html#op=createcustomer",
		ready: ["Create a customer", "Request Body", "Example Response"],
		act: async (page) => {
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
					const heading = link.closest("section")?.querySelector("h2") ?? link;
					const offset =
						heading.getBoundingClientRect().top -
						list.getBoundingClientRect().top;
					list.scrollTop += offset - 12;
				});
		},
	},
} satisfies Record<string, ShotPlan>;

function mobileViewport(width: number): ImageSize {
	return { width, height: (width * 11) / 8 };
}

const PLANS = {
	...DESKTOP,
	"customers-mobile": { ...DESKTOP.customers, viewport: mobileViewport(400) },
	"webhooks-mobile": {
		...DESKTOP.webhooks,
		viewport: mobileViewport(416),
		act: async (page) => {
			await page.getByRole("button", { name: /^View:/ }).click();
			await page.getByRole("menuitemcheckbox", { name: "Time" }).click();
			await page.keyboard.press("Escape");
			await page.getByRole("heading", { name: "Webhooks" }).click();
		},
	},
	"sql-mobile": {
		...DESKTOP.sql,
		viewport: mobileViewport(400),
		path: app(`/database/console?sql=${encodeURIComponent(MOBILE_SQL)}`),
	},
	"usage-mobile": {
		path: DESKTOP.usage.path,
		viewport: mobileViewport(368),
		ready: ["API calls", "Total quantity per day", "Busiest day"],
		act: async (page) => {
			await page.locator(".meter-usage").evaluate((chart) => {
				chart.scrollIntoView({ block: "start" });
			});
		},
	},
	"reference-mobile": {
		path: DESKTOP.reference.path,
		viewport: mobileViewport(400),
		ready: ["Create a customer", "Request Body", "Optional custom ID"],
	},
} satisfies Record<string, ShotPlan>;

type ShotName = keyof typeof PLANS;

function isShotName(name: string): name is ShotName {
	return Object.hasOwn(PLANS, name);
}

const HIDE_POINTER_CSS = `*, *::before, *::after { cursor: none !important; caret-color: transparent !important; }`;

async function waitForReady(page: Page, plan: ShotPlan): Promise<void> {
	for (const text of plan.ready) {
		await page
			.getByText(text, { exact: false })
			.filter({ visible: true })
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
		if (
			document.activeElement instanceof HTMLElement ||
			document.activeElement instanceof SVGElement
		) {
			document.activeElement.blur();
		}
		await new Promise<void>((done) =>
			requestAnimationFrame(() => requestAnimationFrame(() => done())),
		);
	});
	await page.waitForTimeout(600);
}

interface ImageSize {
	width: number;
	height: number;
}

function webpSize(buf: Buffer): ImageSize {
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
	const requested = values.only
		? values.only.split(",").map((name) => name.trim())
		: Object.keys(PLANS);
	const unknown = requested.filter((name) => !isShotName(name));
	if (unknown.length) throw new Error(`Unknown shot(s): ${unknown.join(", ")}`);
	const names = requested.filter(isShotName);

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
			const plan: ShotPlan = PLANS[name];
			const viewport = plan.viewport ?? VIEWPORT;
			const page = await context.newPage();
			try {
				await page.setViewportSize(viewport);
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
					clip: { x: 0, y: 0, ...viewport, scale: SCALE },
				});
				const image = Buffer.from(data, "base64");
				const size = webpSize(image);
				const expected = {
					width: viewport.width * SCALE,
					height: viewport.height * SCALE,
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

	// A partial capture must keep the cache keys for the other previews intact.
	const versions: Record<string, string> = {};
	for (const name of [
		...Object.keys(PLANS),
		"schema-canvas",
		"schema-canvas-mobile",
	]) {
		const bytes = await readFile(join(OUT_DIR, `${name}.webp`));
		versions[name] = createHash("sha256")
			.update(bytes)
			.digest("hex")
			.slice(0, 12);
	}
	await writeFile(
		new URL("../src/components/studio/shot-versions.json", import.meta.url),
		JSON.stringify(versions, null, 2) + "\n",
	);
}

await main();
