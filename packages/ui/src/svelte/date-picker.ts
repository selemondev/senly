/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/calendar.css";
import "../components/popover.css";
import "./floating.css";
import "../components/date-picker.css";
import type { ComponentProps } from "svelte";

import type DatePickerComponent from "./components/date-picker.svelte";

export { default as DatePicker } from "./components/date-picker.svelte";

export type DatePickerProps = ComponentProps<typeof DatePickerComponent>;
