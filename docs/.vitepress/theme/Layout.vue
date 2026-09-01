<script setup lang="ts">
import { useData } from "vitepress";
import DefaultTheme from "vitepress/theme";
import Home from "./Home.vue";

const { frontmatter } = useData();
// Remove these markers when Biome tracks Vue template references from script setup.
void DefaultTheme;
void Home;
void frontmatter;
</script>

<template>
  <Home v-if="frontmatter.layout === 'home'" />
  <DefaultTheme.Layout v-else />
</template>
