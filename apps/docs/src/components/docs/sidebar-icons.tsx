import type * as PageTree from "fumadocs-core/page-tree";
import { CreditCard } from "lucide-react";
import type { ReactNode } from "react";

import { topicPath } from "../../lib/versions";
import { type Brand, BrandLogo } from "../site/brand-label";
import { FolderName } from "./folder-name";
import { FRAMEWORK_SIDEBAR_MARKS } from "./framework-picker";
import { withInlineCommands } from "./index";
import type { DocsSection } from "./section-nav";

const guideBrands = new Map<string, Brand>([
	["/docs/database/postgresql", "PostgreSQL"],
	["/docs/database/mysql", "MySQL"],
	["/docs/database/kysely", "Kysely"],
	["/docs/database/drizzle", "Drizzle"],
	["/docs/redis", "Redis"],
	["/docs/redis/ioredis", "ioredis"],
	["/docs/redis/upstash", "Upstash"],
	["/docs/email/resend", "Resend"],
	["/docs/email/sendy", "Sendy"],
	["/docs/email/sendgrid", "SendGrid"],
	["/docs/email/postmark", "Postmark"],
	["/docs/email/nodemailer", "Nodemailer"],
	["/docs/email/mailersend", "MailerSend"],
	["/docs/email/aws-ses", "Amazon SES"],
	["/docs/file-storage", "S3"],
	["/docs/ingestion/s3", "S3"],
	["/docs/ingestion/opentelemetry", "OpenTelemetry"],
	["/docs/ingestion/mqtt", "MQTT"],
	["/docs/plugins/built-in/better-auth", "Better Auth"],
	["/docs/plugins/built-in/cloudflare-tunnel", "Cloudflare"],
	["/docs/plugins/built-in/whatsapp", "WhatsApp"],
	["/docs/plugins/built-in/telegram", "Telegram"],
	["/docs/benefits/discord", "Discord"],
	["/docs/benefits/github", "GitHub"],
	["/docs/benefits/slack", "Slack"],
	["/docs/senly-ui/react", "React"],
	["/docs/senly-ui/vue", "Vue"],
	["/docs/senly-ui/svelte", "Svelte"],
	["/docs/ui/react", "React"],
	["/docs/ui/vue", "Vue"],
	["/docs/ui/svelte", "Svelte"],
	["/docs/ui/evm-wallet", "EVM"],
	["/docs/payments/daraja", "Daraja"],
	["/docs/payments/stripe", "Stripe"],
	["/docs/payments/bachs", "Bachs"],
	["/docs/payments/flutterwave", "Flutterwave"],
	["/docs/payments/solana", "Solana"],
	["/docs/payments/tron", "Tron"],
	["/docs/payments/evm", "EVM"],
	["/docs/schema/guides/postgresql", "PostgreSQL"],
	["/docs/schema/guides/mysql", "MySQL"],
	["/docs/schema/guides/from-drizzle", "Drizzle"],
	["/docs/schema/reference/openapi", "OpenAPI"],
	["/docs/cli/mcp", "MCP"],
	["/docs/mcp", "MCP"],
	["/docs/x402", "x402"],
]);

const TAB_MARK = "#";

function tabNameOf(node: PageTree.Separator): string | undefined {
	const text = String(node.name);
	return text.startsWith(TAB_MARK) ? text.slice(TAB_MARK.length) : undefined;
}

function iconFor(url: string | undefined): ReactNode {
	if (!url) return undefined;
	url = topicPath(url);
	if (url === "/docs/payments/paystack")
		return <CreditCard aria-hidden="true" className="size-[1em] shrink-0" />;
	const brand = guideBrands.get(url);
	return brand ? <BrandLogo name={brand} /> : FRAMEWORK_SIDEBAR_MARKS.get(url);
}

function firstUrl(nodes: PageTree.Node[]): string | undefined {
	for (const node of nodes) {
		if (node.type === "page") return node.url;
		if (node.type === "folder") {
			const url = node.index?.url ?? firstUrl(node.children);
			if (url) return url;
		}
	}
	return undefined;
}

function withIcons(nodes: PageTree.Node[]): PageTree.Node[] {
	return nodes.map((node) => {
		if (node.type === "separator") return node;
		if (node.type === "page") {
			return {
				...node,
				description: withInlineCommands(node.description),
				icon: node.icon ?? iconFor(node.url),
			};
		}
		const icon = node.icon ?? iconFor(node.index?.url);
		return {
			...node,
			icon,
			index: node.index && { ...node.index, icon: node.index.icon ?? icon },
			children: withIcons(node.children),
		};
	});
}

function toGroups(tab: string, nodes: PageTree.Node[]): PageTree.Node[] {
	const out: PageTree.Node[] = [];
	let group: PageTree.Folder | undefined;
	for (const node of nodes) {
		if (node.type !== "separator") {
			(group?.children ?? out).push(node);
			continue;
		}
		group = {
			type: "folder",
			$id: `group:${tab}:${String(node.name)}`,
			name: node.name,
			collapsible: true,
			defaultOpen: out.length === 0,
			children: [],
		};
		out.push(group);
	}
	return out;
}

function toTabs(nodes: PageTree.Node[]): PageTree.Folder[] {
	const tabs: PageTree.Folder[] = [];
	for (const node of nodes) {
		const name = node.type === "separator" ? tabNameOf(node) : undefined;
		const tab = tabs.at(-1);
		if (name === undefined) {
			tab?.children.push(node);
			continue;
		}
		tabs.push({
			type: "folder",
			$id: `tab:${name}`,
			name,
			root: true,
			children: [],
		});
	}
	return tabs.map((tab) => ({
		...tab,
		children: toGroups(String(tab.name), tab.children),
	}));
}

function pageUrls(nodes: PageTree.Node[]): string[] {
	return nodes.flatMap((node) => {
		if (node.type === "page") return [node.url];
		if (node.type === "folder") {
			return [
				...(node.index ? [node.index.url] : []),
				...pageUrls(node.children),
			];
		}
		return [];
	});
}

function withFirstChildOpen(nodes: PageTree.Node[]): PageTree.Node[] {
	return nodes.map((node) => {
		if (node.type !== "folder") return node;
		const children = withFirstChildOpen(node.children);
		const url = firstUrl(node.children);
		if (node.index || url === undefined) return { ...node, children };
		return {
			...node,
			name: (
				<FolderName name={node.name} url={url} urls={pageUrls(node.children)} />
			),
			children,
		};
	});
}

export function withDocsTabs(root: PageTree.Root): PageTree.Root {
	return {
		...root,
		children: toTabs(withIcons(root.children)).map((tab) => ({
			...tab,
			children: withFirstChildOpen(tab.children),
		})),
	};
}

const SECTION_DESCRIPTIONS = new Map([
	["Docs", "Guides for billing in your application"],
	["CLI", "Set up, migrate and test from the terminal"],
	["Studio", "The local billing dashboard"],
	["Billing components", "Checkout, pricing and portal screens"],
	["Senly UI", "Components for React, Vue and Svelte"],
	["Schema", "Every table Senly adds to your database"],
	["MCP", "Zero-secret MCP server for AI agents"],
	["Agentic commerce", "Let AI agents buy within limits"],
	["API reference", "Every HTTP endpoint and error"],
]);

export function sectionDescriptionOf(
	section: string | undefined,
): string | undefined {
	return section ? SECTION_DESCRIPTIONS.get(section) : undefined;
}

export function docsSections(root: PageTree.Root): DocsSection[] {
	return root.children.flatMap((node) => {
		if (node.type !== "folder" || !node.root) return [];
		const urls = pageUrls(node.children);
		const url = urls[0];
		if (url === undefined) return [];
		const title = String(node.name);
		const description = SECTION_DESCRIPTIONS.get(title) ?? "";
		return [{ title, description, url, urls }];
	});
}

export interface PagePlacement {
	section: string;
	group: string;
}

export function placementOf(
	root: PageTree.Root,
	url: string,
): PagePlacement | undefined {
	const placement: PagePlacement = { section: "", group: "" };
	function walk(nodes: PageTree.Node[]): boolean {
		for (const node of nodes) {
			if (node.type === "separator") {
				const section = tabNameOf(node);
				if (section === undefined) {
					placement.group = String(node.name);
				} else {
					placement.section = section;
					placement.group = "";
				}
			} else if (node.type === "page") {
				if (node.url === url) return true;
			} else if (node.index?.url === url || walk(node.children)) {
				return true;
			}
		}
		return false;
	}
	return walk(root.children) ? placement : undefined;
}

export function groupNameOf(
	root: PageTree.Root,
	url: string,
): string | undefined {
	return placementOf(root, url)?.group;
}
