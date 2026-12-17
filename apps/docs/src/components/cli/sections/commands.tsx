"use client";

import { Button, buttonVariants } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import { ArrowUpRight, ChevronDown } from "lucide-react";

import { PackageManagerPicker } from "@/components/landing/kit/command-chip";
import { runCommand } from "@/components/landing/kit/install-command";
import { usePackageManager } from "@/components/landing/kit/package-manager";

const groups = {
	Testing: [
		[
			"trigger invoice.paid",
			"Create a paid invoice event on your local dev server.",
			"trigger",
		],
		[
			"listen --forward-to http://localhost:3000/webhooks",
			"Forward events to your local webhook handler.",
			"local-webhooks",
		],
		[
			'clocks create --name "Annual renewal" --time 2030-01-31',
			"Create a test clock to simulate subscription renewals.",
			"clock",
		],
		["dev", "Start local EVM and Solana chains for test payments.", "dev"],
	],
	Project: [
		["init", "Add billing to a new or existing app.", "init"],
		["doctor", "Check your configuration and database connection.", "doctor"],
		[
			"studio --read-only",
			"Inspect billing data in Studio in development mode.",
			"studio",
		],
		[
			"upgrade --dry-run",
			"Preview package upgrades before installing them.",
			"upgrade",
		],
	],
	Database: [
		[
			"migrate --dry-run",
			"Compare the billing schema with your database.",
			"migrate",
		],
		[
			"generate --name add_invoices",
			"Write a named SQL migration for review.",
			"generate",
		],
		[
			"migrate --dry-run --json",
			"Get a machine-readable migration plan for CI.",
			"json-output",
		],
	],
	Agents: [
		[
			"agents add --agent claude,codex",
			"Write billing instructions for Claude Code and Codex.",
			"agents",
		],
		[
			'ai "add a yearly plan"',
			"Hand a pricing change to a coding agent.",
			"ai",
		],
		[
			"mcp --print-config cursor",
			"Print the MCP configuration for Cursor.",
			"mcp",
		],
	],
} as const;
type Group = keyof typeof groups;
export function Commands({
	group,
	open,
	setOpen,
}: {
	group: Group;
	open: boolean;
	setOpen: (open: boolean) => void;
}) {
	const [manager, setManager] = usePackageManager();
	return (
		<>
			<Button
				variant="ghost"
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				aria-controls="commands"
			>
				Related commands{" "}
				<ChevronDown
					aria-hidden="true"
					size={16}
					className={open ? "rotate-180" : ""}
				/>
			</Button>
			<div hidden={!open} id="commands" className="w-full pb-4">
				<div className="my-4 flex flex-wrap items-center justify-end gap-3">
					<span className="text-(length:--senly-text-base)">
						Package manager
					</span>
					<div className="w-28">
						<PackageManagerPicker
							label="Package manager for related commands"
							manager={manager}
							setManager={setManager}
						/>
					</div>
				</div>
				<ul className="divide-y divide-fd-border border-y border-fd-border">
					{groups[group].map(([args, description, doc]) => {
						const command =
							(doc === "studio" ? "NODE_ENV=development " : "") +
							runCommand(manager, "@senlys/cli@next", args);
						return (
							<li key={args} className="flex items-center gap-4 py-4">
								<div className="min-w-0 flex-1">
									<code
										translate="no"
										className="font-mono text-(length:--senly-text-base) font-medium text-fd-foreground [overflow-wrap:anywhere]"
									>
										<span className="text-fd-muted-foreground">
											{command.slice(0, -args.length)}
										</span>
										{args.split(" ").map((word, index) => (
											<span key={index}>
												{index > 0 ? " " : null}
												<span className="inline-block max-w-full">{word}</span>
											</span>
										))}
									</code>
									<p className="mt-1 text-(length:--senly-text-base) leading-relaxed text-pretty text-fd-muted-foreground">
										{description}
									</p>
								</div>
								<div className="flex shrink-0 flex-col items-center gap-2 sm:flex-row">
									<CopyButton
										key={command}
										size="sm"
										value={command}
										subject={"command " + command}
										title="Copy command"
									/>
									<a
										href={"/docs/cli/" + doc}
										aria-label={args + " documentation"}
										className={buttonVariants({ variant: "ghost", size: "sm" })}
									>
										<span className="hidden sm:inline">Docs</span>
										<ArrowUpRight aria-hidden="true" size={16} />
									</a>
								</div>
							</li>
						);
					})}
				</ul>
			</div>
		</>
	);
}
