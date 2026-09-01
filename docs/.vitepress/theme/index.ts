import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import Layout from "./Layout.vue";
import "./tokens.css";
import "./styles.css";

const theme: Theme = {
	...DefaultTheme,
	Layout,
};

export default theme;
