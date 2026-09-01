import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Menu, X } from "lucide-react";
import { useId, useState } from "react";
import "@/styles/landing.css";
import { gitRepositoryUrl } from "@/lib/shared";

export const Route = createFileRoute("/")({
	component: Home,
});

const securityUrl = `${gitRepositoryUrl}/security/advisories/new`;

const docsLinks = [
	{ splat: "", label: "Overview" },
	{ splat: "architecture", label: "Architecture" },
	{ splat: "packages", label: "Packages" },
	{ splat: "development", label: "Development" },
] as const;

function Home() {
	return (
		<div className="senly-home">
			<a className="senly-skip" href="#main">
				Skip to content
			</a>
			<SiteHeader />
			<main id="main">
				<Hero />
				<WhySenly />
				<SectionHeading />
				<FeatureGrid />
				<ClosingCta />
			</main>
			<SiteFooter />
		</div>
	);
}

function SiteHeader() {
	const [open, setOpen] = useState(false);
	const menuId = useId();

	return (
		<header className="senly-top">
			<div className="senly-wrap">
				<div className="senly-top__inner">
					<Link className="senly-brand" to="/">
						Senly
						<span className="senly-brand__tag">Engineering</span>
					</Link>

					<nav
						aria-label="Primary"
						className="senly-top__nav"
						data-open={open}
						id={menuId}
					>
						<div className="senly-top__menu">
							{docsLinks.map((item) => (
								<Link
									className="senly-top__link"
									key={item.label}
									onClick={() => setOpen(false)}
									params={{ _splat: item.splat }}
									to="/docs/$"
								>
									{item.label}
								</Link>
							))}
							<a
								className="senly-top__link"
								href={gitRepositoryUrl}
								onClick={() => setOpen(false)}
								rel="noreferrer"
								target="_blank"
							>
								GitHub
							</a>
						</div>
					</nav>

					<button
						aria-controls={menuId}
						aria-expanded={open}
						className="senly-top__toggle"
						onClick={() => setOpen((value) => !value)}
						type="button"
					>
						{open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
						Menu
					</button>
				</div>
			</div>
		</header>
	);
}

function Hero() {
	return (
		<section aria-labelledby="senly-hero-title">
			<div className="senly-wrap senly-wrap--ticks">
				<div className="senly-hero">
					<div className="senly-hero__copy">
						<p className="senly-eyebrow">
							<span className="senly-eyebrow__dot" />
							Bun workspace · TypeScript
						</p>
						<h1 className="senly-hero__title" id="senly-hero-title">
							Billing infrastructure for mobile money.
						</h1>
						<p className="senly-hero__summary senly-lede">
							Senly is a TypeScript billing framework for applications that
							charge through mobile money. This site records the repository
							structure, the contract each package owns, and the workflow that
							keeps both correct.
						</p>
						<div className="senly-hero__actions">
							<Link
								className="senly-btn senly-btn--primary"
								params={{ _splat: "" }}
								to="/docs/$"
							>
								Read the docs
								<ArrowRight aria-hidden="true" className="senly-btn__arrow" />
							</Link>
							<a
								className="senly-btn"
								href={gitRepositoryUrl}
								rel="noreferrer"
								target="_blank"
							>
								View the repository
								<ArrowUpRight aria-hidden="true" />
							</a>
						</div>
						<p className="senly-hero__meta">
							<span>One public entry package</span>
							<span>Ten focused packages</span>
							<span>Provider-neutral contracts</span>
						</p>
					</div>

					<div className="senly-hero__stage">
						<div className="senly-terminal">
							<div className="senly-terminal__bar">
								<span className="senly-terminal__dot" />
								<span className="senly-terminal__dot" />
								<span className="senly-terminal__dot" />
								<span className="senly-terminal__name">senly — bun</span>
							</div>
							<div className="senly-terminal__body">
								<p className="senly-terminal__line">
									<span className="senly-terminal__prompt">$</span>
									<span>bun add senly</span>
								</p>
								<p className="senly-terminal__line senly-terminal__out">
									resolving the unified server entry package
								</p>
								<p className="senly-terminal__line senly-terminal__ok">
									✓ schema · machines · webhooks · email · logger
								</p>
								<p className="senly-terminal__line">
									<span className="senly-terminal__prompt">$</span>
									<span>bun --filter docs dev</span>
								</p>
								<p className="senly-terminal__line senly-terminal__out">
									docs ready on http://localhost:3000
									<span className="senly-terminal__caret" />
								</p>
							</div>
						</div>

						<ul className="senly-stack">
							<li className="senly-stack__item senly-stack__item--lead">
								senly
							</li>
							{[
								"@senly/schema",
								"@senly/machines",
								"@senly/webhooks",
								"@senly/email",
								"@senly/redis",
								"@senly/logger",
								"@senly/errors",
								"@senly/std-env",
								"@senly/shared",
								"@senly/ui",
							].map((name) => (
								<li className="senly-stack__item" key={name}>
									{name}
								</li>
							))}
						</ul>
					</div>
				</div>
			</div>
		</section>
	);
}

function WhySenly() {
	const learnMore = (
		<Link
			className="senly-btn"
			params={{ _splat: "architecture" }}
			to="/docs/$"
		>
			Read the architecture
			<ArrowRight aria-hidden="true" className="senly-btn__arrow" />
		</Link>
	);

	return (
		<section aria-labelledby="senly-why-title">
			<div className="senly-wrap senly-wrap--ticks senly-wrap--rule senly-pad">
				<div className="senly-intro">
					<div className="senly-intro__aside">
						<div className="senly-intro__head">
							<p className="senly-eyebrow">
								<span className="senly-eyebrow__dot" />
								Why Senly
							</p>
							<h2 className="senly-intro__title" id="senly-why-title">
								Mobile money billing has no standard.
							</h2>
							<span className="senly-intro__action--wide">{learnMore}</span>
						</div>
					</div>

					<div className="senly-intro__body">
						<p className="senly-lede">
							Every integration drifts. Two teams solve the same problem in two
							different ways, and both ship gaps that nobody accounted for.
							Nothing arrives with batteries included, so each product rebuilds
							late payments, repeated callbacks, and refunds from scratch.
						</p>
						<p className="senly-lede">
							Senly answers that with one typed framework. It targets one-time
							payments, subscriptions, usage-based pricing, seats, entitlements,
							invoices, refunds, and provider integrations, and it keeps
							provider-specific behavior behind contracts and adapters. Core
							packages never require one database,{" "}
							<code className="senly-code">Redis</code> service, email service,
							or mobile money provider.
						</p>
						<span className="senly-intro__action--narrow">{learnMore}</span>
					</div>
				</div>
			</div>
		</section>
	);
}

function SectionHeading() {
	return (
		<div className="senly-wrap senly-wrap--ticks senly-wrap--rule">
			<div className="senly-heading">
				<p className="senly-eyebrow">
					<span className="senly-eyebrow__dot" />
					What the packages give you
				</p>
				<h2 className="senly-heading__title">Portable. Typed. Explicit.</h2>
				<p className="senly-heading__sub senly-lede">
					Each workspace package owns a narrow contract and exposes an explicit
					export map. Import the unified entry package, or take only the
					contract you need.
				</p>
			</div>
		</div>
	);
}

function FeatureGrid() {
	return (
		<section aria-label="Package capabilities">
			<div className="senly-wrap senly-wrap--ticks senly-wrap--rule">
				<div className="senly-features">
					<article className="senly-feature">
						<h3 className="senly-feature__title">Portable schemas</h3>
						<p className="senly-feature__text">
							<code className="senly-code">@senly/schema</code> describes
							billing tables once and generates DDL for PostgreSQL and MySQL
							from the same portable definition.
						</p>
						<div aria-hidden="true" className="senly-feature__visual">
							<div className="senly-panel">
								<div className="senly-fan">
									<span className="senly-fan__node senly-fan__node--source">
										schema
									</span>
									<span className="senly-fan__wire" />
									<span className="senly-fan__branch">
										<span className="senly-fan__node">postgresql</span>
										<span className="senly-fan__node">mysql</span>
									</span>
								</div>
							</div>
						</div>
					</article>

					<article className="senly-feature">
						<h3 className="senly-feature__title">Explicit lifecycle state</h3>
						<p className="senly-feature__text">
							<code className="senly-code senly-code--zest">
								@senly/machines
							</code>{" "}
							holds payment-intent, subscription, and invoice transitions in
							XState machines. Transport handlers never create a second
							transition model.
						</p>
						<div aria-hidden="true" className="senly-feature__visual">
							<div className="senly-panel">
								<div className="senly-flow">
									<span className="senly-flow__state">created</span>
									<span className="senly-flow__arrow">→</span>
									<span className="senly-flow__state senly-flow__state--active">
										processing
									</span>
									<span className="senly-flow__arrow">→</span>
									<span className="senly-flow__state">succeeded</span>
									<span className="senly-flow__arrow">↘</span>
									<span className="senly-flow__state senly-flow__state--halt">
										failed
									</span>
								</div>
							</div>
						</div>
					</article>

					<article className="senly-feature">
						<h3 className="senly-feature__title">Verified webhooks</h3>
						<p className="senly-feature__text">
							<code className="senly-code senly-code--aqua">
								@senly/webhooks
							</code>{" "}
							signs and verifies payloads, builds delivery headers, and
							validates destinations. The contract is runtime-neutral, so the
							same code runs on any host.
						</p>
						<div aria-hidden="true" className="senly-feature__visual">
							<div className="senly-panel">
								<div className="senly-pipe">
									{[
										["01", "sign", "hmac"],
										["02", "verify", "timing-safe"],
										["03", "validate destination", "allowed"],
										["04", "deliver", "headers"],
									].map(([index, label, badge]) => (
										<div className="senly-pipe__step" key={index}>
											<span className="senly-pipe__index">{index}</span>
											<span className="senly-pipe__label">{label}</span>
											<span className="senly-pipe__badge">{badge}</span>
										</div>
									))}
								</div>
							</div>
						</div>
					</article>

					<article className="senly-feature">
						<h3 className="senly-feature__title">Scoped React components</h3>
						<p className="senly-feature__text">
							<code className="senly-code">@senly/ui</code> ships accessible
							components with automatic, scoped styles. Import a component from
							its subpath and its CSS comes with it. No global stylesheet.
						</p>
						<div aria-hidden="true" className="senly-feature__visual">
							<div className="senly-panel">
								<div className="senly-scope">
									<span className="senly-scope__import">
										import &#123; Button &#125; from "@senly/ui/button"
									</span>
									<div className="senly-scope__frame">
										<div className="senly-scope__row">
											<span className="senly-scope__token">
												<span className="senly-scope__swatch" />
												--senly-color-primary
											</span>
											<span className="senly-scope__token">
												--senly-radius-control
											</span>
										</div>
										<div className="senly-scope__row">
											<span className="senly-scope__token">button.css</span>
											<span className="senly-scope__token">scoped</span>
										</div>
									</div>
								</div>
							</div>
						</div>
					</article>
				</div>
			</div>

			<div className="senly-wrap senly-wrap--rule">
				<div className="senly-center">
					<Link
						className="senly-btn"
						params={{ _splat: "packages" }}
						to="/docs/$"
					>
						See the full package map
						<ArrowRight aria-hidden="true" className="senly-btn__arrow" />
					</Link>
				</div>
			</div>
		</section>
	);
}

function ClosingCta() {
	return (
		<section aria-labelledby="senly-cta-title">
			<div className="senly-wrap senly-wrap--ticks senly-wrap--rule">
				<div className="senly-cta">
					<p className="senly-eyebrow">
						<span className="senly-eyebrow__dot" />
						Start here
					</p>
					<h2 className="senly-cta__title" id="senly-cta-title">
						Start with the repository map.
					</h2>
					<p className="senly-cta__sub senly-lede">
						Read the package boundaries and the dependency direction before you
						change a public contract.
					</p>
					<Link
						className="senly-btn senly-btn--primary"
						params={{ _splat: "" }}
						to="/docs/$"
					>
						Read the docs
						<ArrowRight aria-hidden="true" className="senly-btn__arrow" />
					</Link>
				</div>
			</div>
		</section>
	);
}

function SiteFooter() {
	return (
		<footer className="senly-foot">
			<div className="senly-wrap senly-wrap--ticks senly-wrap--rule">
				<div className="senly-foot__inner">
					<div>
						<Link className="senly-brand" to="/">
							Senly
							<span className="senly-brand__tag">Engineering</span>
						</Link>
						<p className="senly-foot__blurb">
							Billing infrastructure for mobile money, built as a Bun workspace
							of focused TypeScript packages.
						</p>
					</div>

					<nav aria-labelledby="senly-foot-docs">
						<h2 className="senly-foot__title" id="senly-foot-docs">
							Documentation
						</h2>
						<ul className="senly-foot__list">
							{docsLinks.map((item) => (
								<li key={item.label}>
									<Link params={{ _splat: item.splat }} to="/docs/$">
										{item.label}
									</Link>
								</li>
							))}
							<li>
								<Link params={{ _splat: "documentation" }} to="/docs/$">
									Writing documentation
								</Link>
							</li>
						</ul>
					</nav>

					<nav aria-labelledby="senly-foot-project">
						<h2 className="senly-foot__title" id="senly-foot-project">
							Project
						</h2>
						<ul className="senly-foot__list">
							<li>
								<a href={gitRepositoryUrl} rel="noreferrer" target="_blank">
									Repository
								</a>
							</li>
							<li>
								<a href={securityUrl} rel="noreferrer" target="_blank">
									Report a vulnerability
								</a>
							</li>
						</ul>
					</nav>
				</div>
			</div>

			<div className="senly-wrap">
				<div className="senly-foot__legal">
					<span>Released under the MIT License.</span>
					<span>Copyright © 2026 Senly contributors.</span>
				</div>
			</div>
		</footer>
	);
}
