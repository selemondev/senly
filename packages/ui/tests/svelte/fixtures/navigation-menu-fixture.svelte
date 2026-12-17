<script lang="ts">
	import {
		NavigationMenu,
		NavigationMenuContent,
		NavigationMenuItem,
		NavigationMenuLink,
		NavigationMenuList,
		NavigationMenuTrigger,
	} from "../../../src/svelte/navigation-menu.js";

	let { value = $bindable("") }: { value?: string } = $props();
</script>

<NavigationMenu bind:value>
	<NavigationMenuList>
		<NavigationMenuItem value="a">
			<NavigationMenuTrigger>Prod</NavigationMenuTrigger>
			<NavigationMenuContent>
				<NavigationMenuLink href="#a">A</NavigationMenuLink>
			</NavigationMenuContent>
		</NavigationMenuItem>
		<NavigationMenuItem>
			<NavigationMenuLink href="#b">B</NavigationMenuLink>
		</NavigationMenuItem>
	</NavigationMenuList>
</NavigationMenu>
<output data-testid="value">{value}</output>
