import { GITHUB_URL } from "@/lib/site";

import { SiteLogo } from "./logo";

const links = [
	{ label: "Docs", href: "/docs" },
	{ label: "GitHub", href: GITHUB_URL },
	{ label: "Releases", href: `${GITHUB_URL}/releases` },
	{
		label: "Report a vulnerability",
		href: `${GITHUB_URL}/security/advisories/new`,
	},
];

export function SiteFooter() {
	return (
		<footer className="border-t border-fd-border">
			<div className="mx-auto flex w-full max-w-(--fd-layout-width) flex-col gap-6 px-4 py-10 md:flex-row md:items-center md:justify-between">
				<a
					href="/"
					aria-label="Senly home"
					className="inline-flex min-h-11 items-center self-start text-fd-foreground"
				>
					<SiteLogo aria-hidden="true" />
				</a>
				<nav aria-label="Footer">
					<ul className="flex flex-wrap gap-x-6 gap-y-2">
						{links.map((link) => (
							<li key={link.label}>
								<a
									href={link.href}
									className="inline-flex min-h-11 items-center text-sm text-fd-muted-foreground transition-colors hover:text-fd-foreground"
								>
									{link.label}
								</a>
							</li>
						))}
					</ul>
				</nav>
				<p className="text-sm text-fd-muted-foreground">
					© 2026 Senly contributors. MIT licensed.
				</p>
			</div>
		</footer>
	);
}
