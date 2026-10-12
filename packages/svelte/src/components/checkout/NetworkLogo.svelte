<script lang="ts">
	import type { NetworkLogo } from "@senly/billing-core";
	import type { SVGAttributes } from "svelte/elements";

	type Props = SVGAttributes<SVGSVGElement> & { logo: NetworkLogo };

	let { logo, ...rest }: Props = $props();
</script>

<svg aria-hidden="true" viewBox={logo.viewBox} {...rest}>
	{#each logo.paths as path (path.d)}
		<path
			d={path.d}
			fill={path.fill}
			fill-rule={path.fillRule}
			stroke={path.stroke}
			stroke-width={path.strokeWidth}
		/>
	{/each}
</svg>
