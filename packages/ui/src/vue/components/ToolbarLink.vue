<script setup lang="ts">
import { useToolbarItem } from "./toolbar-context";

const item = useToolbarItem(() => true);
</script>

<template>
	<a
		:tabindex="item.tabindex()"
		:data-orientation="item.orientation()"
		data-slot="toolbar-link"
		class="senly-toolbar__link"
		@focus="item.onFocus"
	>
		<slot />
	</a>
</template>
