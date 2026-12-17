<script lang="ts">
	import { type NetworkLogo, scopeNetworkLogo } from "@senly/billing-core";
	import type { SVGAttributes } from "svelte/elements";

	type Props = SVGAttributes<SVGSVGElement> & { logo: NetworkLogo };

	let { logo, ...rest }: Props = $props();
	const id = $props.id();
	const scoped = $derived(scopeNetworkLogo(logo, id));
</script>

<svg aria-hidden="true" viewBox={scoped.viewBox} {...rest}
	>{#if scoped.gradients?.length}<defs
			>{#each scoped.gradients as gradient (gradient.id)}<linearGradient
					id={gradient.id}
					x1={gradient.x1}
					y1={gradient.y1}
					x2={gradient.x2}
					y2={gradient.y2}
					gradientUnits="userSpaceOnUse"
					>{#each gradient.stops as stop (stop.offset)}<stop
							offset={stop.offset}
							stop-color={stop.color}
						/>{/each}</linearGradient
				>{/each}</defs
		>{/if}{#each scoped.paths as path, index (index)}<path
			d={path.d}
			fill={path.fill}
			fill-rule={path.fillRule}
			stroke={path.stroke}
			stroke-width={path.strokeWidth}
		/>{/each}</svg
>
