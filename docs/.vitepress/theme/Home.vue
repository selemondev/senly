<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import "./home.css";

const REPO = "https://github.com/selemondev/senly";

const navOpen = ref(false);
const toggle = ref<HTMLButtonElement | null>(null);
const desktopQuery = "(min-width: 60rem)";

const openNav = (): void => {
	navOpen.value = true;
};

const closeNav = (): void => {
	if (!navOpen.value) return;
	navOpen.value = false;
	toggle.value?.focus();
};

const toggleNav = (): void => {
	if (navOpen.value) {
		closeNav();
		return;
	}
	openNav();
};
const resetDesktopNav = (): void => {
	if (window.matchMedia(desktopQuery).matches) navOpen.value = false;
};

onMounted(() => {
	window.addEventListener("resize", resetDesktopNav);
	resetDesktopNav();
});

onBeforeUnmount(() => {
	window.removeEventListener("resize", resetDesktopNav);
});
// Remove these markers when Biome tracks Vue template references from script setup.
void REPO;
void toggleNav;
</script>

<template>
	<div class="senly-home">
		<a class="sh-skip" href="#senly-main">Skip to content</a>

		<div class="sh-head" @keydown.escape="closeNav">
			<div class="sh-wrap">
				<header class="sh-head__bar">
					<div class="sh-head__left">
						<a class="sh-mark" href="/" aria-label="Senly home">Senly</a>
						<nav class="sh-nav" aria-label="Main">
							<a class="sh-navlink" href="/guide/">Guide</a>
							<a class="sh-navlink" href="/packages/">Packages</a>
							<a
								class="sh-navlink"
								:href="REPO"
								target="_blank"
								rel="noopener noreferrer"
								>GitHub</a
							>
						</nav>
					</div>
					<div class="sh-head__right">
						<a class="sh-btn sh-head__cta" href="/guide/">Read the guide</a>
						<button
							ref="toggle"
							type="button"
							class="sh-burger"
							aria-controls="senly-mobile-nav"
							:aria-expanded="navOpen ? 'true' : 'false'"
							@click="toggleNav"
						>
							<span class="sh-burger__bars" aria-hidden="true">
								<span></span>
								<span></span>
								<span></span>
							</span>
							Menu
						</button>
					</div>
				</header>
				<nav
					v-show="navOpen"
					id="senly-mobile-nav"
					class="sh-drawer"
					aria-label="Mobile"
				>
					<ul class="sh-drawer__list">
						<li><a href="/guide/" @click="closeNav">Guide</a></li>
						<li>
							<a href="/guide/development" @click="closeNav">Development</a>
						</li>
						<li><a href="/packages/" @click="closeNav">Packages</a></li>
						<li>
							<a
								:href="REPO"
								target="_blank"
								rel="noopener noreferrer"
								@click="closeNav"
								>GitHub</a
							>
						</li>
					</ul>
				</nav>
			</div>
			<div class="sh-wrap sh-wrap--ticks sh-ticks"></div>
		</div>

		<main id="senly-main">
			<div class="sh-wrap sh-wrap--ticks">
				<div class="sh-hero">
					<div class="sh-hero__copy">
						<p class="sh-eyebrow">TypeScript &middot; Mobile money</p>
						<h1>Billing infrastructure for mobile money</h1>
						<p class="sh-lead">
							Senly is a billing framework for TypeScript applications that
							charge over mobile money. Typed contracts, portable schemas,
							explicit lifecycle state, and verified webhooks, in one place.
						</p>
						<div class="sh-hero__actions">
							<a class="sh-btn sh-btn--primary" href="/guide/"
								>Read the guide</a
							>
							<a
								class="sh-btn"
								:href="REPO"
								target="_blank"
								rel="noopener noreferrer"
								>View on GitHub</a
							>
						</div>
					</div>

					<div class="sh-hero__panel">
						<div class="sh-term">
							<div class="sh-term__bar">
								<span class="sh-term__dots" aria-hidden="true">
									<span></span>
									<span></span>
									<span></span>
								</span>
								<span class="sh-term__title">Install</span>
							</div>
							<div class="sh-term__body">
								<p class="sh-term__line">
									git clone https://github.com/selemondev/senly.git
								</p>
								<p class="sh-term__note">
									Clone the repository to use the current source.
								</p>
								<p class="sh-term__line">bun install</p>
								<p class="sh-term__note">
									Install the locked workspace dependencies with Bun.
								</p>
								<p class="sh-term__line">bun run docs</p>
								<p class="sh-term__note">
									Start this documentation site locally.
								</p>
								<p class="sh-term__line">
									<span class="sh-caret" aria-hidden="true"></span>
								</p>
							</div>
						</div>
						<ul class="sh-chips" aria-label="Senly packages">
							<li class="is-core">senly</li>
							<li>@senly/schema</li>
							<li>@senly/machines</li>
							<li>@senly/webhooks</li>
							<li>@senly/email</li>
							<li>@senly/logger</li>
							<li>@senly/redis</li>
							<li>@senly/errors</li>
							<li>@senly/std-env</li>
							<li>@senly/shared</li>
							<li>@senly/ui</li>
						</ul>
					</div>
				</div>
			</div>

			<section class="sh-wrap sh-wrap--ticks sh-rule sh-pad">
				<div class="sh-why">
					<div class="sh-why__head">
						<p class="sh-eyebrow">Why Senly</p>
						<h2 class="sh-why__title">
							Billing on mobile money has no standard
						</h2>
						<a class="sh-btn sh-why__link" href="/guide/"
							>Read the introduction</a
						>
					</div>
					<div class="sh-why__body">
						<p>
							Every integration drifts. Two teams solve the same problem in two
							different ways, and both ship security holes that were unaccounted
							for. Nothing arrives with batteries included.
						</p>
						<p>
							Senly separates billing contracts from provider adapters and
							runtime services. An application depends only on the parts that it
							uses: the unified
							<code class="sh-code sh-code--brand">senly</code> entry point, or
							a single focused package.
						</p>
					</div>
				</div>
			</section>

			<section class="sh-wrap sh-rule sh-statement">
				<h2>Typed. Portable. Explicit.</h2>
				<p>
					Focused packages expose typed contracts and explicit export maps.
					Your editor knows every field, so mistakes show up before you ship.
				</p>
			</section>

			<section
				class="sh-wrap sh-wrap--ticks sh-rule"
				aria-label="Senly capabilities"
			>
				<h2 class="sh-sr-only">Senly capabilities</h2>
				<div class="sh-grid">
					<article class="sh-cell">
						<div class="sh-cell__head">
							<h3 class="sh-cell__title">One schema, two dialects</h3>
							<p>
								Declare a table once with
								<code class="sh-code sh-code--alt">@senly/schema</code>. The
								generator emits PostgreSQL and MySQL definitions, and adds the
								constraints MySQL needs to match PostgreSQL behavior.
							</p>
						</div>
						<div class="sh-cell__viz">
							<div class="sh-viz">
								<div class="sh-viz__head">
									<span>portable column</span>
									<span>generated type</span>
								</div>
								<dl class="sh-map">
									<div>
										<dt>uuid</dt>
										<dd>
											<span data-dialect="postgres">uuid</span>
											<span data-dialect="mysql">varchar(36)</span>
										</dd>
									</div>
									<div>
										<dt>timestamptz</dt>
										<dd>
											<span data-dialect="postgres"
												>timestamp(6) with time zone</span
											>
											<span data-dialect="mysql">datetime(6)</span>
										</dd>
									</div>
									<div>
										<dt>json</dt>
										<dd>
											<span data-dialect="postgres">jsonb</span>
											<span data-dialect="mysql">json</span>
										</dd>
									</div>
								</dl>
							</div>
						</div>
					</article>

					<article class="sh-cell">
						<div class="sh-cell__head">
							<h3 class="sh-cell__title">Lifecycle state you can read</h3>
							<p>
								<code class="sh-code sh-code--alt">@senly/machines</code> models
								payment, subscription, and invoice transitions with XState. An
								illegal transition is refused with a reason instead of quietly
								applied.
							</p>
						</div>
						<div class="sh-cell__viz">
							<div class="sh-viz">
								<div class="sh-viz__head">
									<span>payment_intent</span>
									<span>xstate</span>
								</div>
								<div class="sh-flow">
									<span class="sh-flow__state">REQUIRES_CONFIRMATION</span>
									<span class="sh-flow__arrow" aria-hidden="true">&rarr;</span>
									<span class="sh-flow__state is-active">PROCESSING</span>
									<span class="sh-flow__arrow" aria-hidden="true">&rarr;</span>
									<span class="sh-flow__state is-final">SUCCEEDED</span>
									<span class="sh-flow__event">
										events: CONFIRM &middot; PAYMENT_SUCCEEDED &middot;
										PAYMENT_FAILED &middot; REQUIRES_ACTION &middot; CANCEL
									</span>
								</div>
							</div>
						</div>
					</article>

					<article class="sh-cell">
						<div class="sh-cell__head">
							<h3 class="sh-cell__title">Verified webhook delivery</h3>
							<p>
								<code class="sh-code sh-code--alt">@senly/webhooks</code> signs
								and verifies payloads, validates destinations, and defines the
								delivery headers. Signing secrets carry a
								<code class="sh-code sh-code--cool">whsec_</code> prefix, with
								a five-minute timestamp tolerance during verification.
							</p>
						</div>
						<div class="sh-cell__viz">
							<div class="sh-viz">
								<div class="sh-viz__head">
									<span>delivery headers</span>
									<span>verified</span>
								</div>
								<dl class="sh-headers">
									<div>
										<dt>webhook-id</dt>
										<dd>whd_&hellip;</dd>
									</div>
									<div>
										<dt>webhook-timestamp</dt>
										<dd>300s tolerance</dd>
									</div>
									<div>
										<dt>webhook-signature</dt>
										<dd>v1,&hellip;</dd>
									</div>
									<div>
										<dt>senly-event-type</dt>
										<dd>payment_intent.succeeded</dd>
									</div>
								</dl>
							</div>
						</div>
					</article>

					<article class="sh-cell">
						<div class="sh-cell__head">
							<h3 class="sh-cell__title">Structured logs with redaction</h3>
							<p>
								<code class="sh-code sh-code--alt">@senly/logger</code> adds
								enrichment, sampling, drains, and event streams. Configured
								sensitive keys, including tokens, signatures, and phone
								numbers, become <code class="sh-code">[redacted]</code> before
								a log leaves the process.
							</p>
						</div>
						<div class="sh-cell__viz">
							<div class="sh-viz">
								<div class="sh-viz__head">
									<span>log stream</span>
									<span>redacted</span>
								</div>
								<ul class="sh-logs">
									<li>
										<span class="sh-logs__level">info</span>
										<span>payment_intent.succeeded</span>
										<span
											>authorization=<span class="sh-logs__redacted"
												>[redacted]</span
											></span
										>
									</li>
									<li>
										<span class="sh-logs__level is-warn">warn</span>
										<span>webhook.retry</span>
										<span>attempt=2</span>
									</li>
									<li>
										<span class="sh-logs__level">info</span>
										<span>customer.created</span>
										<span
											>msisdn=<span class="sh-logs__redacted"
												>[redacted]</span
											></span
										>
									</li>
								</ul>
							</div>
						</div>
					</article>
				</div>
			</section>

			<section class="sh-wrap sh-rule sh-midcta">
				<p>Eleven packages. Take the core, or only the contract you need.</p>
				<a class="sh-btn" href="/packages/">Browse the package catalog</a>
			</section>

			<section class="sh-wrap sh-wrap--ticks sh-rule sh-close">
				<h2>Start billing over mobile money</h2>
				<p>
					The guide shows how the packages fit together and how to work on this
					repository.
				</p>
				<a class="sh-btn sh-btn--primary" href="/guide/">Read the guide</a>
			</section>
		</main>

		<footer class="sh-footer">
			<div class="sh-wrap sh-wrap--ticks sh-rule">
				<div class="sh-footer__cols">
					<div>
						<p class="sh-footer__title">Documentation</p>
						<ul class="sh-footer__list">
							<li><a href="/guide/">Introduction</a></li>
							<li><a href="/guide/development">Development</a></li>
							<li><a href="/packages/">Packages</a></li>
						</ul>
					</div>
					<div>
						<p class="sh-footer__title">Packages</p>
						<ul class="sh-footer__list">
							<li>
								<a
									:href="`${REPO}/tree/dev/packages/senly`"
									target="_blank"
									rel="noopener noreferrer"
									>senly</a
								>
							</li>
							<li>
								<a
									:href="`${REPO}/tree/dev/packages/schema`"
									target="_blank"
									rel="noopener noreferrer"
									>@senly/schema</a
								>
							</li>
							<li>
								<a
									:href="`${REPO}/tree/dev/packages/machines`"
									target="_blank"
									rel="noopener noreferrer"
									>@senly/machines</a
								>
							</li>
						</ul>
					</div>
					<div>
						<p class="sh-footer__title">Project</p>
						<ul class="sh-footer__list">
							<li>
								<a :href="REPO" target="_blank" rel="noopener noreferrer"
									>GitHub</a
								>
							</li>
							<li>
								<a
									:href="`${REPO}/releases`"
									target="_blank"
									rel="noopener noreferrer"
									>Releases</a
								>
							</li>
							<li>
								<a
									:href="`${REPO}/security/advisories/new`"
									target="_blank"
									rel="noopener noreferrer"
									>Report a vulnerability</a
								>
							</li>
						</ul>
					</div>
				</div>
			</div>
			<div class="sh-wrap sh-wrap--ticks">
				<div class="sh-footer__legal">
					<p>Released under the MIT License.</p>
					<p>Copyright &copy; 2026 Senly contributors.</p>
				</div>
			</div>
		</footer>
	</div>
</template>
