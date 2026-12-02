/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/button.css";
import "../components/input.css";
import "../components/calendar.css";
import "../components/popover.css";
import "./floating.css";
import "../components/select.css";
import "./select.css";
import "../components/date-picker.css";
import "../components/date-time-picker.css";
import type { ComponentProps } from "svelte";

import type DateTimePickerComponent from "./components/date-time-picker.svelte";

export { default as DateTimePicker } from "./components/date-time-picker.svelte";
export type { DateTimePickerMode } from "./components/date-time-parts.js";

export type DateTimePickerProps = ComponentProps<
	typeof DateTimePickerComponent
>;
