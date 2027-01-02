<script lang="ts">
	import {
		type CustomerPortalAccess,
		type CustomerPortalLabels,
		fill,
		portalActivationsLine,
	} from "@senly/billing-core";
	import { buttonVariants } from "@senly/ui/svelte/button";
	import { CopyButton } from "@senly/ui/svelte/copy-button";

	import PortalIcon from "./PortalIcon.svelte";

	let {
		access,
		labels,
	}: {
		access: CustomerPortalAccess;
		labels: CustomerPortalLabels;
	} = $props();

	const id = $props.id();
	const linkClass = buttonVariants({ variant: "secondary", size: "sm" });
</script>

{#if access.licenseKeys?.length}
	<section class="senly-customer-portal__section" aria-labelledby={`${id}-keys`}>
		<div class="senly-customer-portal__section-head">
			<h4 id={`${id}-keys`} class="senly-customer-portal__label">{labels.licenseKeys}</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			{#each access.licenseKeys as key (key.id)}
				<li class="senly-customer-portal__method">
					<span class="senly-customer-portal__method-icon">
						<PortalIcon name="key" />
					</span>
					<span class="senly-customer-portal__method-text">
						<span class="senly-customer-portal__method-label">{key.name}</span>
						<span class="senly-customer-portal__muted">
							<span class="senly-customer-portal__key">{key.key}</span>
							{" · "}
							{portalActivationsLine(key, labels)}
						</span>
					</span>
					<div class="senly-customer-portal__method-actions">
						<CopyButton
							value={key.copyValue ?? key.key}
							subject={`${key.name} license key`}
							variant="secondary"
							size="sm"
						>
							{labels.copyKey}
						</CopyButton>
					</div>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if access.downloads?.length}
	<section class="senly-customer-portal__section" aria-labelledby={`${id}-downloads`}>
		<div class="senly-customer-portal__section-head">
			<h4 id={`${id}-downloads`} class="senly-customer-portal__label">{labels.downloads}</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			{#each access.downloads as file (file.id)}
				<li class="senly-customer-portal__method">
					<span class="senly-customer-portal__method-icon">
						<PortalIcon name="download" />
					</span>
					<span class="senly-customer-portal__method-text">
						<span class="senly-customer-portal__method-label">{file.name}</span>
						{#if file.detail}
							<span class="senly-customer-portal__muted">{file.detail}</span>
						{/if}
					</span>
					<div class="senly-customer-portal__method-actions">
						<a
							class={linkClass}
							href={file.href}
							download
							aria-label={`${labels.download} ${file.name}`}
						>
							{labels.download}
						</a>
					</div>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if access.communities?.length}
	<section class="senly-customer-portal__section" aria-labelledby={`${id}-communities`}>
		<div class="senly-customer-portal__section-head">
			<h4 id={`${id}-communities`} class="senly-customer-portal__label">{labels.communities}</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			{#each access.communities as community (community.id)}
				{const detail = $derived(community.account
					? fill(labels.connectedAs, { account: community.account })
					: community.detail)}
				<li class="senly-customer-portal__method">
					<span class="senly-customer-portal__method-icon">
						<PortalIcon name="link" />
					</span>
					<span class="senly-customer-portal__method-text">
						<span class="senly-customer-portal__method-label">{community.name}</span>
						{#if detail}
							<span class="senly-customer-portal__muted">{detail}</span>
						{/if}
					</span>
					{#if !community.account && community.connectUrl}
						<div class="senly-customer-portal__method-actions">
							<a
								class={linkClass}
								href={community.connectUrl}
								aria-label={`${labels.connect} ${community.name}`}
							>
								{labels.connect}
							</a>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{/if}
