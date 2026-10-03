<script setup lang="ts">
const props = withDefaults(
	defineProps<{
		eyebrow?: string;
		title: string;
		continuation?: string;
		lede?: string;
		level?: 1 | 2 | 3;
		align?: "left" | "center";
		stacked?: boolean;
	}>(),
	{ level: 2, align: "left", stacked: true },
);
</script>

<template>
	<div
		class="flex flex-col gap-4"
		:class="
			props.align === 'center'
				? 'items-center text-center'
				: 'items-start text-left'
		"
	>
		<p
			v-if="props.eyebrow"
			class="font-mono text-xs uppercase tracking-wide text-white/70"
		>
			{{ props.eyebrow }}
		</p>
		<component :is="`h${props.level}`" class="text-balance">
			<span class="text-white">{{ props.title }}</span>
			<template v-if="props.continuation">
				{{ props.stacked ? "" : " " }}
				<span class="text-grey" :class="{ block: props.stacked }">{{
					props.continuation
				}}</span>
			</template>
		</component>
		<p
			v-if="props.lede"
			class="max-w-xl text-pretty text-white/70"
			:class="{ 'mx-auto': props.align === 'center' }"
		>
			{{ props.lede }}
		</p>
	</div>
</template>
