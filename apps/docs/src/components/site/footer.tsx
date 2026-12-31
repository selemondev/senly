import { GITHUB_URL } from "@/lib/site";

import { SiteLogo } from "./logo";

const sections = [
	{
		title: "Documentation",
		links: [
			["Quickstart", "/docs"],
			["Usage-based billing", "/docs/metering"],
			["Entitlement management", "/docs/entitlements"],
			["API reference", "/docs/api"],
		],
	},
	{
		title: "Developer tools",
		links: [
			["Senly Studio", "/studio"],
			["Senly CLI", "/cli"],
			["Senly Schema", "/schema"],
			["Billing components", "/ui"],
		],
	},
	{
		title: "Integrations",
		links: [
			["Payment providers", "/docs/payments"],
			["Email providers", "/docs/email"],
			["Usage ingestion", "/docs/ingestion"],
			["Plugins", "/docs/plugins"],
		],
	},
	{
		title: "Project",
		links: [
			["Changelog", "/changelog"],
			["GitHub", GITHUB_URL],
			["Report a vulnerability", GITHUB_URL + "/security/advisories/new"],
		],
	},
] as const;

export function SiteFooter() {
	return (
		<footer className="border-t border-fd-border">
			<div className="mx-auto flex max-w-(--fd-layout-width) flex-col gap-8 px-4 py-10 lg:flex-row lg:gap-16">
				<div className="flex items-center justify-between gap-4 lg:flex-col lg:items-start lg:justify-start">
					<a
						href="/"
						aria-label="Senly home"
						className="inline-flex min-h-11 items-center text-fd-foreground"
					>
						<SiteLogo aria-hidden="true" />
					</a>
					<p className="text-sm text-fd-muted-foreground">
						© 2026 Senly. MIT licensed.
					</p>
				</div>
				<nav
					aria-label="Footer"
					className="grid flex-1 grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-4"
				>
					{sections.map(({ title, links }) => (
						<div key={title}>
							<h2 className="mb-2 text-sm font-medium text-fd-foreground">
								{title}
							</h2>
							<ul>
								{links.map(([label, href]) => (
									<li key={href}>
										<a
											href={href}
											className="inline-flex min-h-11 items-center text-sm text-fd-muted-foreground hover:text-fd-foreground focus-visible:text-fd-foreground"
										>
											{label}
										</a>
									</li>
								))}
							</ul>
						</div>
					))}
				</nav>
			</div>
		</footer>
	);
}
