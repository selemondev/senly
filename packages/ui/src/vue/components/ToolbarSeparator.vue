<script setup lang="ts">
import { Separator } from "reka-ui";
import { computed } from "vue";

import { injectToolbarContext } from "./toolbar-context";

const toolbar = injectToolbarContext();
const orientation = computed(() =>
	toolbar.orientation() === "horizontal" ? "vertical" : "horizontal",
);
</script>

<template>
	<Separator
		:orientation="orientation"
		:aria-orientation="orientation"
		data-slot="toolbar-separator"
		class="senly-toolbar__separator"
	/>
</template>
