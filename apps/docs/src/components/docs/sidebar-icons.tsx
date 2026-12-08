import type * as PageTree from "fumadocs-core/page-tree";
import type { ReactNode } from "react";
import { siBetterauth, siSolana } from "simple-icons";

import drizzleSvg from "../../../public/logos/drizzle.svg?raw";
import kyselySvg from "../../../public/logos/kysely.svg?raw";
import mailersendSvg from "../../../public/logos/mailersend.svg?raw";
import postmarkSvg from "../../../public/logos/postmark.svg?raw";
import { fileMark, iconifyMark } from "../landing/ecosystem-logos";
import { FolderName } from "./folder-name";
import { FRAMEWORK_SIDEBAR_MARKS } from "./framework-picker";
import { FrameworkMark } from "./framework-picker-client";
import type { DocsSection } from "./section-nav";
const BRAND_SIDEBAR_MARKS = new Map<string, ReactNode>([
	...FRAMEWORK_SIDEBAR_MARKS,
	// Databases & adapters
	[
		"/docs/database/postgresql",
		<FrameworkMark key="postgresql" mark={iconifyMark("postgresql")} />,
	],
	[
		"/docs/database/mysql",
		<FrameworkMark key="mysql" mark={iconifyMark("mysql-icon")} />,
	],
	[
		"/docs/database/kysely",
		<FrameworkMark key="kysely" mark={fileMark(kyselySvg)} />,
	],
	[
		"/docs/database/drizzle",
		<FrameworkMark key="drizzle" mark={fileMark(drizzleSvg)} />,
	],
	// Redis
	[
		"/docs/services/redis",
		<FrameworkMark key="redis" mark={iconifyMark("redis")} />,
	],
	[
		"/docs/services/ioredis",
		<FrameworkMark key="ioredis" mark={iconifyMark("redis")} />,
	],
	[
		"/docs/services/upstash",
		<FrameworkMark key="upstash" mark={iconifyMark("upstash-icon")} />,
	],
	// Email providers
	[
		"/docs/email/resend",
		<FrameworkMark key="resend" mark={iconifyMark("resend-icon")} />,
	],
	[
		"/docs/email/sendgrid",
		<FrameworkMark key="sendgrid" mark={iconifyMark("sendgrid-icon")} />,
	],
	[
		"/docs/email/postmark",
		<FrameworkMark key="postmark" mark={fileMark(postmarkSvg)} />,
	],
	[
		"/docs/email/nodemailer",
		<FrameworkMark key="nodemailer" mark={{ src: "/logos/nodemailer.png" }} />,
	],
	[
		"/docs/email/mailersend",
		<FrameworkMark key="mailersend" mark={fileMark(mailersendSvg)} />,
	],
	[
		"/docs/email/aws-ses",
		<FrameworkMark key="aws-ses" mark={iconifyMark("aws-ses")} />,
	],
	// Storage
	[
		"/docs/services/storage",
		<FrameworkMark key="aws-s3" mark={iconifyMark("aws-s3")} />,
	],
	// Plugins & ecosystem
	[
		"/docs/plugins/built-in/better-auth",
		<FrameworkMark
			key="better-auth"
			mark={{
				viewBox: "0 0 24 24",
				body: `<path d="${siBetterauth.path}"/>`,
			}}
		/>,
	],
	[
		"/docs/plugins/built-in/cloudflare-tunnel",
		<FrameworkMark key="cloudflare" mark={iconifyMark("cloudflare-icon")} />,
	],
	// Benefit integrations
	[
		"/docs/benefit-types/discord",
		<FrameworkMark key="discord" mark={iconifyMark("discord-icon")} />,
	],
	[
		"/docs/benefit-types/github",
		<FrameworkMark
			key="github"
			mark={iconifyMark("github-icon", [['fill="#161614"', ""]])}
		/>,
	],
	[
		"/docs/benefit-types/slack",
		<FrameworkMark key="slack" mark={iconifyMark("slack-icon")} />,
	],
	[
		"/docs/plugins/built-in/discord",
		<FrameworkMark key="plugin-discord" mark={iconifyMark("discord-icon")} />,
	],
	[
		"/docs/plugins/built-in/github",
		<FrameworkMark
			key="plugin-github"
			mark={iconifyMark("github-icon", [['fill="#161614"', ""]])}
		/>,
	],
	[
		"/docs/plugins/built-in/slack",
		<FrameworkMark key="plugin-slack" mark={iconifyMark("slack-icon")} />,
	],
	// UI framework pages
	[
		"/docs/senly-ui/react",
		<FrameworkMark key="senly-ui-react" mark={iconifyMark("react")} />,
	],
	[
		"/docs/senly-ui/vue",
		<FrameworkMark key="senly-ui-vue" mark={iconifyMark("vue")} />,
	],
	[
		"/docs/senly-ui/svelte",
		<FrameworkMark key="senly-ui-svelte" mark={iconifyMark("svelte-icon")} />,
	],
	[
		"/docs/ui/react",
		<FrameworkMark key="ui-react" mark={iconifyMark("react")} />,
	],
	["/docs/ui/vue", <FrameworkMark key="ui-vue" mark={iconifyMark("vue")} />],
	[
		"/docs/ui/svelte",
		<FrameworkMark key="ui-svelte" mark={iconifyMark("svelte-icon")} />,
	],
	// Payment rails
	[
		"/docs/solana",
		<FrameworkMark
			key="solana"
			mark={{
				viewBox: "0 0 24 24",
				body: `<path fill="#9945FF" d="${siSolana.path}"/>`,
			}}
		/>,
	],
	[
		"/docs/payments/evm",
		<FrameworkMark key="evm" mark={iconifyMark("ethereum-color")} />,
	],
]);

const TAB_MARK = "#";

function tabNameOf(node: PageTree.Separator): string | undefined {
	const text = String(node.name);
	return text.startsWith(TAB_MARK) ? text.slice(TAB_MARK.length) : undefined;
}

function iconFor(url: string | undefined): ReactNode {
	return url === undefined ? undefined : BRAND_SIDEBAR_MARKS.get(url);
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
			return { ...node, icon: node.icon ?? iconFor(node.url) };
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
	["Docs", "Guides for billing in your app"],
	["CLI", "Set up, migrate and test from the terminal"],
	["Studio", "The local billing dashboard"],
	["Billing components", "Checkout, pricing and portal screens"],
	["Senly UI", "Components for React, Vue and Svelte"],
	["Schema", "Every table Senly adds to your database"],
	["MCP", "Zero-secret MCP server for AI agents"],
	["Agentic commerce", "Let AI agents buy within limits"],
	["API reference", "Every HTTP endpoint and error"],
]);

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
