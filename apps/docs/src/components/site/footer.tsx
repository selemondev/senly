import { ArrowUpRight } from "lucide-react";

import { GITHUB_URL } from "@/lib/site";

import { SiteLogo } from "./logo";

import "./footer.css";

const sections = [
	{
		title: "Developer tools",
		links: [
			["Senly Studio", "/studio"],
			["Senly CLI", "/cli"],
			["Senly Schema", "/schema"],
			["Senly UI", "/ui"],
			["Plugins", "/docs/plugins"],
		],
	},
	{
		title: "Billing",
		links: [
			["Checkout", "/docs/checkout"],
			["Subscriptions", "/docs/subscriptions"],
			["Usage billing", "/docs/metering"],
			["Invoices", "/docs/invoices"],
			["Payment links", "/docs/payment-links"],
			["Customer portal", "/docs/customer-portal"],
		],
	},
	{
		title: "Resources",
		links: [
			["Docs", "/docs"],
			["API reference", "/docs/api"],
			["Webhooks", "/docs/webhooks"],
			["Billing examples", "/#industries"],
			["Changelog", "/changelog"],
			["RSS feed", "/changelog.xml", "RSS feed for Senly updates"],
		],
	},
	{
		title: "Project",
		links: [
			["GitHub", GITHUB_URL],
			["Releases", `${GITHUB_URL}/releases`],
			["Issues", `${GITHUB_URL}/issues`],
			["Contributing", `${GITHUB_URL}/blob/dev/CONTRIBUTING.md`],
			["MIT license", `${GITHUB_URL}/blob/dev/LICENSE`],
		],
	},
] as const;

function FooterWordmark() {
	return (
		<div className="site-footer__wordmark" aria-hidden="true">
			<svg aria-hidden="true" width="0" height="0" className="absolute">
				<defs>
					<filter id="footer-inset" colorInterpolationFilters="sRGB">
						<feGaussianBlur in="SourceAlpha" stdDeviation="2" />
						<feOffset dy="2" />
						<feComposite in="SourceAlpha" operator="out" result="edge" />
						<feFlood
							floodColor="var(--senly-color-foreground)"
							floodOpacity=".14"
						/>
						<feComposite in2="edge" operator="in" />
						<feComposite in2="SourceGraphic" operator="over" />
					</filter>
				</defs>
			</svg>
			<SiteLogo
				aria-hidden="true"
				viewBox="342.992 89.304 257.185 84.096"
				width="100%"
				height="100%"
			/>
		</div>
	);
}

export function SiteFooter() {
	return (
		<footer id="footer" className="site-footer -mt-6 text-sm">
			<div className="mx-auto max-w-7xl">
				<nav aria-label="Footer">
					<div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-4 md:gap-x-8">
						{sections.map(({ title, links }) => (
							<div key={title}>
								<h2 className="mb-2 font-semibold text-fd-foreground">
									{title}
								</h2>
								<ul className="grid gap-1">
									{links.map(([label, href, accessibleLabel]) => (
										<li key={href} className="flex">
											<a href={href} aria-label={accessibleLabel}>
												{label}
												{href.startsWith("https:") && (
													<ArrowUpRight size={14} aria-hidden="true" />
												)}
											</a>
										</li>
									))}
								</ul>
							</div>
						))}
					</div>
					<div className="site-footer__base">
						<a href="/" aria-label="Senly home" className="size-11">
							<img src="/logo-mark.svg" alt="" width={36} height={23} />
						</a>
						<p>© 2026 Senly. MIT licensed.</p>
						<a href={`${GITHUB_URL}/security/advisories/new`}>
							Report a vulnerability{" "}
							<ArrowUpRight size={14} aria-hidden="true" />
						</a>
					</div>
				</nav>
				<FooterWordmark />
			</div>
		</footer>
	);
}
