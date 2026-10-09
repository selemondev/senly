import type { ReactNode } from "react";

import { Section } from "@/components/landing/kit/section";

// The connector's first choice in PORT_RANGE_MIN..MAX (packages/studio/src/server/ports.ts).
const ADDRESS = "127.0.0.1:4983";

function Step({
	n,
	title,
	note,
	children,
}: {
	n: number;
	title: string;
	note: string;
	children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-3 rounded-xl border border-fd-border bg-fd-card p-4">
			<div className="flex items-center gap-2.5">
				<span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-fd-border font-mono text-xs text-fd-muted-foreground">
					{n}
				</span>
				<span className="text-sm font-medium text-fd-foreground">{title}</span>
			</div>
			{children}
			<p className="text-sm text-pretty text-fd-muted-foreground">{note}</p>
		</div>
	);
}

function Arrow({ label }: { label: string }) {
	return (
		<div className="flex shrink-0 items-center justify-center gap-1 py-5 lg:w-24 lg:flex-col lg:gap-1.5 lg:px-1 lg:py-0">
			<svg
				viewBox="0 0 40 12"
				className="h-3 w-10 rotate-90 text-fd-muted-foreground lg:rotate-0"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.25"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<path d="M1 6h37M33 1.5 38 6l-5 4.5" />
			</svg>
			<span className="font-mono text-[11px] text-fd-muted-foreground lg:text-center">
				{label}
			</span>
		</div>
	);
}

function SuccessDot() {
	return (
		<span
			className="size-1.5 shrink-0 rounded-full"
			style={{ backgroundColor: "var(--senly-color-success)" }}
		/>
	);
}

function Diagram() {
	return (
		<div
			aria-hidden="true"
			className="flex flex-col lg:flex-row lg:items-stretch"
		>
			<Step
				n={1}
				title="Terminal"
				note="Run in the app's folder. Loads src/senly.ts by default."
			>
				<pre className="overflow-hidden rounded-md bg-fd-muted px-3 py-2.5 font-mono text-[12px] leading-relaxed">
					<span className="text-fd-muted-foreground">$ </span>
					<span className="text-fd-foreground">bunx @senly/studio</span>
					{"\n"}
					<span className="text-fd-muted-foreground">
						Senly Studio running at
					</span>
					{"\n"}
					<span className="text-fd-foreground">http://{ADDRESS}</span>
				</pre>
			</Step>
			<Arrow label="starts" />
			<Step
				n={2}
				title="Connector"
				note="Uses the app's Senly instance and its database. Listens on 127.0.0.1 only."
			>
				<div className="flex flex-col gap-2 rounded-md bg-fd-muted p-2.5 text-[12px]">
					<span className="inline-flex items-center gap-2 self-start rounded-md border border-fd-border bg-fd-card px-2 py-1 font-mono text-fd-foreground">
						<SuccessDot />
						{ADDRESS}
					</span>
					<div className="grid grid-cols-2 gap-2">
						<span className="flex items-center gap-1.5 rounded-md border border-fd-border bg-fd-card px-2 py-1 text-fd-muted-foreground">
							<svg
								viewBox="0 0 16 16"
								className="size-3.5 shrink-0"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.25"
								strokeLinejoin="round"
							>
								<path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" />
								<path d="M9.5 1.5v3h3" />
							</svg>
							Senly instance
						</span>
						<span className="flex items-center gap-1.5 rounded-md border border-fd-border bg-fd-card px-2 py-1 text-fd-muted-foreground">
							<svg
								viewBox="0 0 16 16"
								className="size-3.5 shrink-0"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.25"
							>
								<ellipse cx="8" cy="3.5" rx="5" ry="2" />
								<path d="M3 3.5v9c0 1.1 2.2 2 5 2s5-.9 5-2v-9" />
								<path d="M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" />
							</svg>
							Database
						</span>
					</div>
				</div>
			</Step>
			<Arrow label="paired" />
			<Step
				n={3}
				title="Browser"
				note="The pairing link opens studio.senly.app, which reads records from the connector."
			>
				<div className="overflow-hidden rounded-md border border-fd-border bg-fd-card text-[12px]">
					<div className="flex items-center gap-2 border-b border-fd-border bg-fd-muted px-2.5 py-1.5">
						<span className="flex gap-1">
							<span className="size-1.5 rounded-full bg-fd-border" />
							<span className="size-1.5 rounded-full bg-fd-border" />
							<span className="size-1.5 rounded-full bg-fd-border" />
						</span>
						<span className="inline-flex min-w-0 items-center gap-1.5 truncate rounded-md bg-fd-card px-2 py-0.5 font-mono text-fd-muted-foreground">
							<SuccessDot />
							studio.senly.app
						</span>
					</div>
					<div className="px-2.5 py-2 text-fd-muted-foreground">
						Connected to{" "}
						<span className="font-mono text-fd-foreground">{ADDRESS}</span>
					</div>
				</div>
			</Step>
		</div>
	);
}

export function StudioRuntime() {
	return (
		<Section
			id="runtime"
			wide
			label="How it runs"
			title="One command. No deploy."
			lede="The connector loads the app's Senly instance and listens on 127.0.0.1. The browser reads from it directly, so no record passes through a Senly server."
		>
			<div className="flex flex-col gap-6">
				<ol className="sr-only">
					<li>
						In the app's folder, the command bunx @senly/studio loads the app's
						Senly instance and starts the Studio connector.
					</li>
					<li>
						The connector listens on 127.0.0.1, on port 4983 or the next free
						port up to 4993, and reads the database through the Senly instance.
					</li>
					<li>
						The printed pairing link opens studio.senly.app, which sends the
						link's token with each request and reads records from the connector.
					</li>
				</ol>
				<Diagram />
				<p className="flex items-start gap-2.5 rounded-xl border border-dashed border-fd-border px-4 py-3 text-sm text-pretty text-fd-muted-foreground">
					<svg
						aria-hidden="true"
						viewBox="0 0 16 16"
						className="mt-0.5 size-4 shrink-0 text-fd-foreground"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<rect x="3" y="7" width="10" height="7" rx="1.5" />
						<path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
					</svg>
					<span>
						<span className="font-medium text-fd-foreground">
							Data stays on the machine.
						</span>{" "}
						Customer and invoice records travel from the connector to the
						browser over 127.0.0.1 and are never sent to a Senly server.
					</span>
				</p>
			</div>
		</Section>
	);
}
