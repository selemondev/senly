import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";

import "@senly/ui/tokens.css";
import "./playground.css";

const root = document.getElementById("root");
if (!root) {
	throw new Error("Missing #root element");
}

createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
