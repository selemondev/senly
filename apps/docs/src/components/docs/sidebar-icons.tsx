import type * as PageTree from "fumadocs-core/page-tree";
import type { ReactNode } from "react";

import { siBetterauthPath } from "../../lib/brand-paths";
import { iconifyMark } from "../landing/ecosystem-logos";
import { FolderName } from "./folder-name";
import { FRAMEWORK_SIDEBAR_MARKS } from "./framework-picker";
import { FrameworkMark } from "./framework-picker-client";
import type { DocsSection } from "./section-nav";

const BRAND_SIDEBAR_MARKS = new Map<string, ReactNode>([
	...FRAMEWORK_SIDEBAR_MARKS,
	[
		"/docs/database/postgresql",
		<FrameworkMark
			key="postgresql"
			mark={{ src: "/logos/sidebar/postgresql.svg" }}
		/>,
	],
	[
		"/docs/database/mysql",
		<FrameworkMark
			key="mysql"
			mark={{ src: "/logos/sidebar/mysql-icon.svg" }}
		/>,
	],
	[
		"/docs/database/kysely",
		<FrameworkMark key="kysely" mark={{ src: "/logos/kysely.svg" }} />,
	],
	[
		"/docs/database/drizzle",
		<FrameworkMark key="drizzle" mark={{ src: "/logos/drizzle.svg" }} />,
	],
	[
		"/docs/redis",
		<FrameworkMark key="redis" mark={{ src: "/logos/sidebar/redis.svg" }} />,
	],
	[
		"/docs/redis/ioredis",
		<FrameworkMark key="ioredis" mark={{ src: "/logos/sidebar/redis.svg" }} />,
	],
	[
		"/docs/redis/upstash",
		<FrameworkMark
			key="upstash"
			mark={{ src: "/logos/sidebar/upstash-icon.svg" }}
		/>,
	],
	[
		"/docs/email/resend",
		<FrameworkMark key="resend" mark={iconifyMark("resend-icon")} />,
	],
	[
		"/docs/email/sendgrid",
		<FrameworkMark
			key="sendgrid"
			mark={{ src: "/logos/sidebar/sendgrid-icon.svg" }}
		/>,
	],
	[
		"/docs/email/postmark",
		<FrameworkMark key="postmark" mark={{ src: "/logos/postmark.svg" }} />,
	],
	[
		"/docs/email/nodemailer",
		<FrameworkMark key="nodemailer" mark={{ src: "/logos/nodemailer.png" }} />,
	],
	[
		"/docs/email/mailersend",
		<FrameworkMark key="mailersend" mark={{ src: "/logos/mailersend.svg" }} />,
	],
	[
		"/docs/email/aws-ses",
		<FrameworkMark
			key="aws-ses"
			mark={{ src: "/logos/sidebar/aws-ses.svg" }}
		/>,
	],
	[
		"/docs/file-storage",
		<FrameworkMark key="aws-s3" mark={{ src: "/logos/sidebar/aws-s3.svg" }} />,
	],
	[
		"/docs/plugins/built-in/better-auth",
		<FrameworkMark
			key="better-auth"
			mark={{
				viewBox: "0 0 24 24",
				body: `<path d="${siBetterauthPath}"/>`,
			}}
		/>,
	],
	[
		"/docs/plugins/built-in/cloudflare-tunnel",
		<FrameworkMark
			key="cloudflare"
			mark={{ src: "/logos/sidebar/cloudflare-icon.svg" }}
		/>,
	],
	[
		"/docs/plugins/built-in/whatsapp",
		<FrameworkMark
			key="whatsapp"
			mark={{ src: "/logos/sidebar/whatsapp-icon.svg" }}
		/>,
	],
	[
		"/docs/plugins/built-in/telegram",
		<FrameworkMark
			key="telegram"
			mark={{ src: "/logos/sidebar/telegram.svg" }}
		/>,
	],
	[
		"/docs/benefits/discord",
		<FrameworkMark
			key="discord"
			mark={{ src: "/logos/sidebar/discord-icon.svg" }}
		/>,
	],
	[
		"/docs/benefits/github",
		<FrameworkMark
			key="github"
			mark={iconifyMark("github-icon", [['fill="#161614"', ""]])}
		/>,
	],
	[
		"/docs/benefits/slack",
		<FrameworkMark
			key="slack"
			mark={{ src: "/logos/sidebar/slack-icon.svg" }}
		/>,
	],
	[
		"/docs/senly-ui/react",
		<FrameworkMark
			key="senly-ui-react"
			mark={{ src: "/logos/sidebar/react.svg" }}
		/>,
	],
	[
		"/docs/senly-ui/vue",
		<FrameworkMark
			key="senly-ui-vue"
			mark={{ src: "/logos/sidebar/vue.svg" }}
		/>,
	],
	[
		"/docs/senly-ui/svelte",
		<FrameworkMark
			key="senly-ui-svelte"
			mark={{ src: "/logos/sidebar/svelte-icon.svg" }}
		/>,
	],
	[
		"/docs/ui/react",
		<FrameworkMark key="ui-react" mark={{ src: "/logos/sidebar/react.svg" }} />,
	],
	[
		"/docs/ui/vue",
		<FrameworkMark key="ui-vue" mark={{ src: "/logos/sidebar/vue.svg" }} />,
	],
	[
		"/docs/ui/svelte",
		<FrameworkMark
			key="ui-svelte"
			mark={{ src: "/logos/sidebar/svelte-icon.svg" }}
		/>,
	],
	[
		"/docs/payments/solana",
		<FrameworkMark key="solana" mark={{ src: "/logos/sidebar/solana.svg" }} />,
	],
	[
		"/docs/payments/evm",
		<FrameworkMark
			key="evm"
			mark={{ src: "/logos/sidebar/ethereum-color.svg" }}
		/>,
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
