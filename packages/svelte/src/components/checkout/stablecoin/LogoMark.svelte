<script lang="ts">
	import type { NetworkLogo as Logo } from "@senly/billing-core";
	import type { SVGAttributes } from "svelte/elements";

	import NetworkLogo from "../NetworkLogo.svelte";

	type Props = Omit<SVGAttributes<SVGSVGElement>, "children"> & {
		logo: Logo;
		size?: number;
	};

	let { logo, size, ...rest }: Props = $props();
</script>

<NetworkLogo {logo} focusable="false" width={size} height={size} {...rest} />
