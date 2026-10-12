<script lang="ts" module>
	import type { UsageMeter } from "@senly/billing-core";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type { UsageMeter };

	export type UsageMetersProps = {
		meters: UsageMeter[];
		title?: RenderableNode;
		period?: string;
		onUpgrade?: () => void;
		formatNumber?: (n: number) => string;
		upgradeLabel?: RenderableNode;
		upgradeHint?: RenderableNode;
		emptyLabel?: RenderableNode;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		formatNumber as defaultFormatNumber,
		metersNearLimit,
		sharedResetDate,
		USAGE_METERS_DEFAULTS,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import Button from "../../ui/button.svelte";
	import { cn } from "../../ui/cn.js";
	import UsageMeterRow from "./UsageMeterRow.svelte";

	let {
		meters,
		title = USAGE_METERS_DEFAULTS.title,
		period,
		onUpgrade,
		formatNumber = defaultFormatNumber,
		upgradeLabel = USAGE_METERS_DEFAULTS.upgradeLabel,
		upgradeHint = USAGE_METERS_DEFAULTS.upgradeHint,
		emptyLabel = USAGE_METERS_DEFAULTS.emptyLabel,
		class: className,
	}: UsageMetersProps = $props();

	const headingId = $props.id();
	const sharedReset = $derived(sharedResetDate(meters));
	const showUpgrade = $derived(metersNearLimit(meters) && onUpgrade !== undefined);
	const showFooter = $derived(showUpgrade || sharedReset !== undefined);
</script>

<!-- Markup is written without whitespace between tags so textContent matches the React output. -->
<section aria-labelledby={headingId} class={cn("senly-usage-meters", className)}
	><header class="senly-usage-meters__header"
		><h2 id={headingId} class="senly-usage-meters__title"><RenderNode node={title} /></h2
		>{#if period}<p class="senly-usage-meters__period">{period}</p>{/if}</header
	>{#if meters.length === 0}<p class="senly-usage-meters__empty"><RenderNode node={emptyLabel} /></p
		>{:else}<ul class="senly-usage-meters__list"
			>{#each meters as meter (meter.id)}<UsageMeterRow
					{meter}
					{formatNumber}
					showReset={sharedReset === undefined}
				/>{/each}</ul
		>{/if}{#if showFooter}<footer class="senly-usage-meters__footer"
			><div class="senly-usage-meters__footer-text"
				>{#if showUpgrade}<p class="senly-usage-meters__hint"><RenderNode node={upgradeHint} /></p
					>{/if}{#if sharedReset}<p class="senly-usage-meters__resets">Usage resets on {sharedReset}</p
					>{/if}</div
			>{#if showUpgrade}<Button size="sm" onclick={() => onUpgrade?.()}
					><RenderNode node={upgradeLabel} /></Button
				>{/if}</footer
		>{/if}</section
>
