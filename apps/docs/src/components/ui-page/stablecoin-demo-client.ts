import {
	createCheckoutClient,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutTransport,
	type StablecoinAttemptStage,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinNetworkOption,
	type WalletConnector,
	type WalletInfo,
} from "@senly/react";

const DEMO_ADDRESS = "0x7A3f9C2e5B8d41E6a0F4c9D2b7E15a8C3d6F0b94";
const DEMO_SOLANA_ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const DEMO_TX =
	"0x9c4e2a7f1b8d3e6c5a0f9b2d7e4c1a8f3b6d9e2c5a8f1b4d7e0c3a6f9b2d5e8c";
const DEMO_SOLANA_TX =
	"5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const RESERVATION = 4213;
const EXPIRES_MS = 15 * 60_000;
const MANUAL_SEND_MS = 20_000;
const DETECTED_MS = 1_500;
const CONFIRMING_MS = 3_000;
const CONNECT_MS = 900;
const SEND_MS = 1_200;
const MOBILE_MONEY_MS = 2_500;

const METAMASK_ICON =
	"data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzUiIGhlaWdodD0iMzQiIHZpZXdCb3g9IjAgMCAzNSAzNCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTMyLjcwNzcgMzIuNzUyMkwyNS4xNjg4IDMwLjUxNzRMMTkuNDgzMyAzMy45MDA4TDE1LjUxNjcgMzMuODk5MUw5LjgyNzkzIDMwLjUxNzRMMi4yOTIyNSAzMi43NTIyTDAgMjUuMDQ4OUwyLjI5MjI1IDE2LjQ5OTNMMCA5LjI3MDk0TDIuMjkyMjUgMC4zMTIyNTZMMTQuMDY3NCA3LjMxNTU0SDIwLjkzMjZMMzIuNzA3NyAwLjMxMjI1NkwzNSA5LjI3MDk0TDMyLjcwNzcgMTYuNDk5M0wzNSAyNS4wNDg5TDMyLjcwNzcgMzIuNzUyMloiIGZpbGw9IiNGRjVDMTYiLz4KPHBhdGggZD0iTTIuMjkzOTUgMC4zMTIyNTZMMTQuMDY5MSA3LjMyMDQ3TDEzLjYwMDggMTIuMTMwMUwyLjI5Mzk1IDAuMzEyMjU2WiIgZmlsbD0iI0ZGNUMxNiIvPgo8cGF0aCBkPSJNOS44Mjk1OSAyNS4wNTIyTDE1LjAxMDYgMjguOTgxMUw5LjgyOTU5IDMwLjUxNzVWMjUuMDUyMloiIGZpbGw9IiNGRjVDMTYiLz4KPHBhdGggZD0iTTE0LjU5NjYgMTguNTU2NUwxMy42MDA5IDEyLjEzMzNMNy4yMjY5MiAxNi41MDA5TDcuMjIzNjMgMTYuNDk5M1YxNi41MDI1TDcuMjQzMzUgMjAuOTk4M0w5LjgyODA5IDE4LjU1NjVIOS44Mjk3NEgxNC41OTY2WiIgZmlsbD0iI0ZGNUMxNiIvPgo8cGF0aCBkPSJNMzIuNzA3NyAwLjMxMjI1NkwyMC45MzI2IDcuMzIwNDdMMjEuMzk5MyAxMi4xMzAxTDMyLjcwNzcgMC4zMTIyNTZaIiBmaWxsPSIjRkY1QzE2Ii8+CjxwYXRoIGQ9Ik0yNS4xNzIyIDI1LjA1MjJMMTkuOTkxMiAyOC45ODExTDI1LjE3MjIgMzAuNTE3NVYyNS4wNTIyWiIgZmlsbD0iI0ZGNUMxNiIvPgo8cGF0aCBkPSJNMjcuNzc2NiAxNi41MDI1SDI3Ljc3ODNIMjcuNzc2NlYxNi40OTkzTDI3Ljc3NSAxNi41MDA5TDIxLjQwMSAxMi4xMzMzTDIwLjQwNTMgMTguNTU2NUgyNS4xNzIyTDI3Ljc1ODYgMjAuOTk4M0wyNy43NzY2IDE2LjUwMjVaIiBmaWxsPSIjRkY1QzE2Ii8+CjxwYXRoIGQ9Ik05LjgyNzkzIDMwLjUxNzVMMi4yOTIyNSAzMi43NTIyTDAgMjUuMDUyMkg5LjgyNzkzVjMwLjUxNzVaIiBmaWxsPSIjRTM0ODA3Ii8+CjxwYXRoIGQ9Ik0xNC41OTQ3IDE4LjU1NDlMMTYuMDM0MSAyNy44NDA2TDE0LjAzOTMgMjIuNjc3N0w3LjIzOTc1IDIwLjk5ODRMOS44MjYxMyAxOC41NTQ5SDE0LjU5M0gxNC41OTQ3WiIgZmlsbD0iI0UzNDgwNyIvPgo8cGF0aCBkPSJNMjUuMTcyMSAzMC41MTc1TDMyLjcwNzggMzIuNzUyMkwzNS4wMDAxIDI1LjA1MjJIMjUuMTcyMVYzMC41MTc1WiIgZmlsbD0iI0UzNDgwNyIvPgo8cGF0aCBkPSJNMjAuNDA1MyAxOC41NTQ5TDE4Ljk2NTggMjcuODQwNkwyMC45NjA3IDIyLjY3NzdMMjcuNzYwMiAyMC45OTg0TDI1LjE3MjIgMTguNTU0OUgyMC40MDUzWiIgZmlsbD0iI0UzNDgwNyIvPgo8cGF0aCBkPSJNMCAyNS4wNDg4TDIuMjkyMjUgMTYuNDk5M0g3LjIyMTgzTDcuMjM5OTEgMjAuOTk2N0wxNC4wMzk0IDIyLjY3NkwxNi4wMzQzIDI3LjgzODlMMTUuMDA4OSAyOC45NzZMOS44Mjc5MyAyNS4wNDcySDBWMjUuMDQ4OFoiIGZpbGw9IiNGRjhENUQiLz4KPHBhdGggZD0iTTM1LjAwMDEgMjUuMDQ4OEwzMi43MDc4IDE2LjQ5OTNIMjcuNzc4M0wyNy43NjAyIDIwLjk5NjdMMjAuOTYwNyAyMi42NzZMMTguOTY1OCAyNy44Mzg5TDE5Ljk5MTIgMjguOTc2TDI1LjE3MjIgMjUuMDQ3MkgzNS4wMDAxVjI1LjA0ODhaIiBmaWxsPSIjRkY4RDVEIi8+CjxwYXRoIGQ9Ik0yMC45MzI1IDcuMzE1NDNIMTcuNDk5OUgxNC4wNjczTDEzLjYwMDYgMTIuMTI1MUwxNi4wMzQyIDI3LjgzNEgxOC45NjU2TDIxLjQwMDggMTIuMTI1MUwyMC45MzI1IDcuMzE1NDNaIiBmaWxsPSIjRkY4RDVEIi8+CjxwYXRoIGQ9Ik0yLjI5MjI1IDAuMzEyMjU2TDAgOS4yNzA5NEwyLjI5MjI1IDE2LjQ5OTNINy4yMjE4M0wxMy41OTkxIDEyLjEzMDFMMi4yOTIyNSAwLjMxMjI1NloiIGZpbGw9IiM2NjE4MDAiLz4KPHBhdGggZD0iTTEzLjE3IDIwLjQxOTlIMTAuOTM2OUw5LjcyMDk1IDIxLjYwNjJMMTQuMDQwOSAyMi42NzI3TDEzLjE3IDIwLjQxODJWMjAuNDE5OVoiIGZpbGw9IiM2NjE4MDAiLz4KPHBhdGggZD0iTTMyLjcwNzcgMC4zMTIyNTZMMzQuOTk5OSA5LjI3MDk0TDMyLjcwNzcgMTYuNDk5M0gyNy43NzgxTDIxLjQwMDkgMTIuMTMwMUwzMi43MDc3IDAuMzEyMjU2WiIgZmlsbD0iIzY2MTgwMCIvPgo8cGF0aCBkPSJNMjEuODMzIDIwLjQxOTlIMjQuMDY5NEwyNS4yODUzIDIxLjYwNzlMMjAuOTYwNCAyMi42NzZMMjEuODMzIDIwLjQxODJWMjAuNDE5OVoiIGZpbGw9IiM2NjE4MDAiLz4KPHBhdGggZD0iTTE5LjQ4MTcgMzAuODM2MkwxOS45OTExIDI4Ljk3OTRMMTguOTY1OCAyNy44NDIzSDE2LjAzMjdMMTUuMDA3MyAyOC45Nzk0TDE1LjUxNjcgMzAuODM2MiIgZmlsbD0iIzY2MTgwMCIvPgo8cGF0aCBkPSJNMTkuNDgxNiAzMC44MzU5VjMzLjkwMjFIMTUuNTE2NlYzMC44MzU5SDE5LjQ4MTZaIiBmaWxsPSIjQzBDNENEIi8+CjxwYXRoIGQ9Ik05LjgyOTU5IDMwLjUxNDJMMTUuNTIgMzMuOTAwOFYzMC44MzQ2TDE1LjAxMDYgMjguOTc3OEw5LjgyOTU5IDMwLjUxNDJaIiBmaWxsPSIjRTdFQkY2Ii8+CjxwYXRoIGQ9Ik0yNS4xNzIxIDMwLjUxNDJMMTkuNDgxNyAzMy45MDA4VjMwLjgzNDZMMTkuOTkxMSAyOC45Nzc4TDI1LjE3MjEgMzAuNTE0MloiIGZpbGw9IiNFN0VCRjYiLz4KPC9zdmc+";
const COINBASE_ICON =
	"data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAyNCIgaGVpZ2h0PSIxMDI0IiB2aWV3Qm94PSIwIDAgMTAyNCAxMDI0IiBmaWxsPSJub25lIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPgo8Y2lyY2xlIGN4PSI1MTIiIGN5PSI1MTIiIHI9IjUxMiIgZmlsbD0iIzAwNTJGRiIvPgo8cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGNsaXAtcnVsZT0iZXZlbm9kZCIgZD0iTTE1MiA1MTJDMTUyIDcxMC44MjMgMzEzLjE3NyA4NzIgNTEyIDg3MkM3MTAuODIzIDg3MiA4NzIgNzEwLjgyMyA4NzIgNTEyQzg3MiAzMTMuMTc3IDcxMC44MjMgMTUyIDUxMiAxNTJDMzEzLjE3NyAxNTIgMTUyIDMxMy4xNzcgMTUyIDUxMlpNNDIwIDM5NkM0MDYuNzQ1IDM5NiAzOTYgNDA2Ljc0NSAzOTYgNDIwVjYwNEMzOTYgNjE3LjI1NSA0MDYuNzQ1IDYyOCA0MjAgNjI4SDYwNEM2MTcuMjU1IDYyOCA2MjggNjE3LjI1NSA2MjggNjA0VjQyMEM2MjggNDA2Ljc0NSA2MTcuMjU1IDM5NiA2MDQgMzk2SDQyMFoiIGZpbGw9IndoaXRlIi8+Cjwvc3ZnPgo=";
const RABBY_ICON =
	"data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAiIGhlaWdodD0iMjAiIHZpZXdCb3g9IjAgMCAyMCAyMCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTE5LjM4MzggMTEuMTgzN0MyMC4xMjg2IDkuNTIwMDIgMTYuNDQ2OCA0Ljg3MTg4IDEyLjkyOTUgMi45MzUzN0MxMC43MTI0IDEuNDM1MTggOC40MDIyMSAxLjY0MTI4IDcuOTM0MzIgMi4yOTk5OEM2LjkwNzUgMy43NDU1NSAxMS4zMzQ0IDQuOTcwNDUgMTQuMjk1MSA2LjM5OTgzQzEzLjY1ODYgNi42NzYyNCAxMy4wNTg5IDcuMTcyMjggMTIuNzA2MiA3LjgwNjY1QzExLjYwMjUgNi42MDE2NCA5LjE3OTg5IDUuNTYzOTYgNi4zMzcyNCA2LjM5OTgzQzQuNDIxNjQgNi45NjMxMSAyLjgyOTYzIDguMjkxMDUgMi4yMTQzMiAxMC4yOTY3QzIuMDY0ODEgMTAuMjMwMyAxLjg5OTI4IDEwLjE5MzQgMS43MjUxMyAxMC4xOTM0QzEuMDU5MTYgMTAuMTkzNCAwLjUxOTI4NyAxMC43MzMzIDAuNTE5Mjg3IDExLjM5OTJDMC41MTkyODcgMTIuMDY1MiAxLjA1OTE2IDEyLjYwNTEgMS43MjUxMyAxMi42MDUxQzEuODQ4NTcgMTIuNjA1MSAyLjIzNDUzIDEyLjUyMjMgMi4yMzQ1MyAxMi41MjIzTDguNDAyMjEgMTIuNTY3QzUuOTM1NjIgMTYuNDc5OSAzLjk4NjMyIDE3LjA1MiAzLjk4NjMyIDE3LjcyOTlDMy45ODYzMiAxOC40MDc4IDUuODUxNDUgMTguMjI0MSA2LjU1MTc3IDE3Ljk3MTRDOS45MDQyNyAxNi43NjE3IDEzLjUwNSAxMi45OTE4IDE0LjEyMjkgMTEuOTA2NUMxNi43MTc2IDEyLjIzMDIgMTguODk4MyAxMi4yNjg1IDE5LjM4MzggMTEuMTgzN1oiIGZpbGw9InVybCgjcGFpbnQwX2xpbmVhcl8xNzkzOF81MTk1KSIvPgo8cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGNsaXAtcnVsZT0iZXZlbm9kZCIgZD0iTTE0LjI5NDcgNi40MDAwNkMxNC4yOTQ5IDYuNDAwMTMgMTQuMjk1IDYuNDAwMjEgMTQuMjk1MiA2LjQwMDI4QzE0LjQzMjQgNi4zNDYyMiAxNC40MTAyIDYuMTQzNTQgMTQuMzcyNSA1Ljk4NDM4QzE0LjI4NTkgNS42MTg1NSAxMi43OTE2IDQuMTQyOTMgMTEuMzg4MyAzLjQ4MTk5QzkuNDc2MjUgMi41ODE0MiA4LjA2ODI0IDIuNjI3OCA3Ljg2MDExIDMuMDQyODRDOC4yNDk1OCAzLjg0MTE1IDEwLjA1NTMgNC41OTA2NiAxMS45NDEyIDUuMzczNDZDMTIuNzQ1OCA1LjcwNzQzIDEzLjU2NSA2LjA0NzQ1IDE0LjI5NTEgNi4zOTk5MUMxNC4yOTQ5IDYuMzk5OTYgMTQuMjk0OCA2LjQwMDAxIDE0LjI5NDcgNi40MDAwNloiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl8xNzkzOF81MTk1KSIvPgo8cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGNsaXAtcnVsZT0iZXZlbm9kZCIgZD0iTTExLjg2ODYgMTQuNDM0NkMxMS40ODE5IDE0LjI4NjggMTEuMDQ1MSAxNC4xNTEyIDEwLjU0ODQgMTQuMDI4MkMxMS4wNzc5IDEzLjA4MDcgMTEuMTg5MSAxMS42NzggMTAuNjg5IDEwLjc5MTFDOS45ODcxMiA5LjU0NjQ5IDkuMTA2MSA4Ljg4NDAzIDcuMDU4ODQgOC44ODQwM0M1LjkzMjgzIDguODg0MDMgMi45MDExNCA5LjI2MzMxIDIuODQ3MzIgMTEuNzk0MUMyLjg0MTY3IDEyLjA1OTYgMi44NDcxOCAxMi4zMDMgMi44NjY0IDEyLjUyNjhMOC40MDI1IDEyLjU2NjlDNy42NTYxNiAxMy43NTA5IDYuOTU3MTggMTQuNjI5IDYuMzQ1MjMgMTUuMjk2OEM3LjA3OTk2IDE1LjQ4NSA3LjY4NjI5IDE1LjY0MzEgOC4yNDI5NCAxNS43ODgyQzguNzcxMTQgMTUuOTI1OSA5LjI1NDYyIDE2LjA1MTkgOS43NjA2MyAxNi4xODFDMTAuNTI0IDE1LjYyNDkgMTEuMjQxNiAxNS4wMTg1IDExLjg2ODYgMTQuNDM0NloiIGZpbGw9InVybCgjcGFpbnQyX2xpbmVhcl8xNzkzOF81MTk1KSIvPgo8cGF0aCBkPSJNMi4xNDA0NCAxMi4yNjY3QzIuMzY2NTkgMTQuMTg5MyAzLjQ1OTIgMTQuOTQyNyA1LjY5MTg0IDE1LjE2NTdDNy45MjQ0OCAxNS4zODg2IDkuMjA1MTYgMTUuMjM5MSAxMC45MTAyIDE1LjM5NDJDMTIuMzM0MiAxNS41MjM3IDEzLjYwNTcgMTYuMjQ5NCAxNC4wNzczIDE1Ljk5ODZDMTQuNTAxOSAxNS43NzI5IDE0LjI2NDQgMTQuOTU3NiAxMy42OTYzIDE0LjQzNDVDMTIuOTYgMTMuNzU2NCAxMS45NDEgMTMuMjg0OSAxMC4xNDc5IDEzLjExNzZDMTAuNTA1MiAxMi4xMzkyIDEwLjQwNTEgMTAuNzY3MyA5Ljg1MDA5IDEwLjAyMUM5LjA0NzY0IDguOTQxNzkgNy41NjY0NyA4LjQ1Mzg4IDUuNjkxODQgOC42NjcwNUMzLjczMzI5IDguODg5NzcgMS44NTY2MSA5Ljg1NDAyIDIuMTQwNDQgMTIuMjY2N1oiIGZpbGw9InVybCgjcGFpbnQzX2xpbmVhcl8xNzkzOF81MTk1KSIvPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzE3OTM4XzUxOTUiIHgxPSI2LjExNDE5IiB5MT0iOS43MTA0MyIgeDI9IjE5LjIyMzUiIHkyPSIxMy40MjgiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzg3OTdGRiIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNBQUE4RkYiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDFfbGluZWFyXzE3OTM4XzUxOTUiIHgxPSIxNy4wMTU5IiB5MT0iOS40NjEyNiIgeDI9IjcuNTU3MDEiIHkyPSItMC4wMjA3ODg0IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CjxzdG9wIHN0b3AtY29sb3I9IiMzQjIyQTAiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjNTE1NkQ4IiBzdG9wLW9wYWNpdHk9IjAiLz4KPC9saW5lYXJHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDJfbGluZWFyXzE3OTM4XzUxOTUiIHgxPSIxMi4xMzE4IiB5MT0iMTQuNzY0OSIgeDI9IjMuMDQ1NCIgeTI9IjkuNTQwODIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzNCMUU4RiIvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM2QTZGRkIiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50M19saW5lYXJfMTc5MzhfNTE5NSIgeDE9IjYuODk2ODEiIHkxPSI5LjYxMjU4IiB4Mj0iMTMuMDM4NSIgeTI9IjE3LjQxNjIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzg4OThGRiIvPgo8c3RvcCBvZmZzZXQ9IjAuOTgzODk1IiBzdG9wLWNvbG9yPSIjNUY0N0YxIi8+CjwvbGluZWFyR3JhZGllbnQ+CjwvZGVmcz4KPC9zdmc+";
const WALLETCONNECT_ICON =
	"data:image/svg+xml;base64,PHN2ZyBmaWxsPSJub25lIiBoZWlnaHQ9IjMzMiIgdmlld0JveD0iMCAwIDQ4MCAzMzIiIHdpZHRoPSI0ODAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHBhdGggZD0ibTEyNi42MTMgOTMuOTg0MmM2Mi42MjItNjEuMzEyMyAxNjQuMTUyLTYxLjMxMjMgMjI2Ljc3NSAwbDcuNTM2IDcuMzc4OGMzLjEzMSAzLjA2NiAzLjEzMSA4LjAzNiAwIDExLjEwMmwtMjUuNzgxIDI1LjI0MmMtMS41NjYgMS41MzMtNC4xMDQgMS41MzMtNS42NyAwbC0xMC4zNzEtMTAuMTU0Yy00My42ODctNDIuNzczNC0xMTQuNTE3LTQyLjc3MzQtMTU4LjIwNCAwbC0xMS4xMDcgMTAuODc0Yy0xLjU2NSAxLjUzMy00LjEwMyAxLjUzMy01LjY2OSAwbC0yNS43ODEtMjUuMjQyYy0zLjEzMi0zLjA2Ni0zLjEzMi04LjAzNiAwLTExLjEwMnptMjgwLjA5MyA1Mi4yMDM4IDIyLjk0NiAyMi40NjVjMy4xMzEgMy4wNjYgMy4xMzEgOC4wMzYgMCAxMS4xMDJsLTEwMy40NjMgMTAxLjMwMWMtMy4xMzEgMy4wNjUtOC4yMDggMy4wNjUtMTEuMzM5IDBsLTczLjQzMi03MS44OTZjLS43ODMtLjc2Ny0yLjA1Mi0uNzY3LTIuODM1IDBsLTczLjQzIDcxLjg5NmMtMy4xMzEgMy4wNjUtOC4yMDggMy4wNjUtMTEuMzM5IDBsLTEwMy40NjU3LTEwMS4zMDJjLTMuMTMxMS0zLjA2Ni0zLjEzMTEtOC4wMzYgMC0xMS4xMDJsMjIuOTQ1Ni0yMi40NjZjMy4xMzExLTMuMDY1IDguMjA3Ny0zLjA2NSAxMS4zMzg4IDBsNzMuNDMzMyA3MS44OTdjLjc4Mi43NjcgMi4wNTEuNzY3IDIuODM0IDBsNzMuNDI5LTcxLjg5N2MzLjEzMS0zLjA2NSA4LjIwOC0zLjA2NSAxMS4zMzkgMGw3My40MzMgNzEuODk3Yy43ODMuNzY3IDIuMDUyLjc2NyAyLjgzNSAwbDczLjQzMS03MS44OTVjMy4xMzItMy4wNjYgOC4yMDgtMy4wNjYgMTEuMzM5IDB6IiBmaWxsPSIjMzM5NmZmIi8+PC9zdmc+";
const PHANTOM_ICON =
	"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDgiIGhlaWdodD0iMTA4IiB2aWV3Qm94PSIwIDAgMTA4IDEwOCIgZmlsbD0ibm9uZSI+CjxyZWN0IHdpZHRoPSIxMDgiIGhlaWdodD0iMTA4IiByeD0iMjYiIGZpbGw9IiNBQjlGRjIiLz4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik00Ni41MjY3IDY5LjkyMjlDNDIuMDA1NCA3Ni44NTA5IDM0LjQyOTIgODUuNjE4MiAyNC4zNDggODUuNjE4MkMxOS41ODI0IDg1LjYxODIgMTUgODMuNjU2MyAxNSA3NS4xMzQyQzE1IDUzLjQzMDUgNDQuNjMyNiAxOS44MzI3IDcyLjEyNjggMTkuODMyN0M4Ny43NjggMTkuODMyNyA5NCAzMC42ODQ2IDk0IDQzLjAwNzlDOTQgNTguODI1OCA4My43MzU1IDc2LjkxMjIgNzMuNTMyMSA3Ni45MTIyQzcwLjI5MzkgNzYuOTEyMiA2OC43MDUzIDc1LjEzNDIgNjguNzA1MyA3Mi4zMTRDNjguNzA1MyA3MS41NzgzIDY4LjgyNzUgNzAuNzgxMiA2OS4wNzE5IDY5LjkyMjlDNjUuNTg5MyA3NS44Njk5IDU4Ljg2ODUgODEuMzg3OCA1Mi41NzU0IDgxLjM4NzhDNDcuOTkzIDgxLjM4NzggNDUuNjcxMyA3OC41MDYzIDQ1LjY3MTMgNzQuNDU5OEM0NS42NzEzIDcyLjk4ODQgNDUuOTc2OCA3MS40NTU2IDQ2LjUyNjcgNjkuOTIyOVpNODMuNjc2MSA0Mi41Nzk0QzgzLjY3NjEgNDYuMTcwNCA4MS41NTc1IDQ3Ljk2NTggNzkuMTg3NSA0Ny45NjU4Qzc2Ljc4MTYgNDcuOTY1OCA3NC42OTg5IDQ2LjE3MDQgNzQuNjk4OSA0Mi41Nzk0Qzc0LjY5ODkgMzguOTg4NSA3Ni43ODE2IDM3LjE5MzEgNzkuMTg3NSAzNy4xOTMxQzgxLjU1NzUgMzcuMTkzMSA4My42NzYxIDM4Ljk4ODUgODMuNjc2MSA0Mi41Nzk0Wk03MC4yMTAzIDQyLjU3OTVDNzAuMjEwMyA0Ni4xNzA0IDY4LjA5MTYgNDcuOTY1OCA2NS43MjE2IDQ3Ljk2NThDNjMuMzE1NyA0Ny45NjU4IDYxLjIzMyA0Ni4xNzA0IDYxLjIzMyA0Mi41Nzk1QzYxLjIzMyAzOC45ODg1IDYzLjMxNTcgMzcuMTkzMSA2NS43MjE2IDM3LjE5MzFDNjguMDkxNiAzNy4xOTMxIDcwLjIxMDMgMzguOTg4NSA3MC4yMTAzIDQyLjU3OTVaIiBmaWxsPSIjRkZGREY4Ii8+Cjwvc3ZnPg==";
const SOLFLARE_ICON =
	"data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiPz48c3ZnIGlkPSJTIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1MCA1MCI+PGRlZnM+PHN0eWxlPi5jbHMtMXtmaWxsOiMwMjA1MGE7c3Ryb2tlOiNmZmVmNDY7c3Ryb2tlLW1pdGVybGltaXQ6MTA7c3Ryb2tlLXdpZHRoOi41cHg7fS5jbHMtMntmaWxsOiNmZmVmNDY7fTwvc3R5bGU+PC9kZWZzPjxyZWN0IGNsYXNzPSJjbHMtMiIgeD0iMCIgd2lkdGg9IjUwIiBoZWlnaHQ9IjUwIiByeD0iMTIiIHJ5PSIxMiIvPjxwYXRoIGNsYXNzPSJjbHMtMSIgZD0iTTI0LjIzLDI2LjQybDIuNDYtMi4zOCw0LjU5LDEuNWMzLjAxLDEsNC41MSwyLjg0LDQuNTEsNS40MywwLDEuOTYtLjc1LDMuMjYtMi4yNSw0LjkzbC0uNDYuNS4xNy0xLjE3Yy42Ny00LjI2LS41OC02LjA5LTQuNzItNy40M2wtNC4zLTEuMzhoMFpNMTguMDUsMTEuODVsMTIuNTIsNC4xNy0yLjcxLDIuNTktNi41MS0yLjE3Yy0yLjI1LS43NS0zLjAxLTEuOTYtMy4zLTQuNTF2LS4wOGgwWk0xNy4zLDMzLjA2bDIuODQtMi43MSw1LjM0LDEuNzVjMi44LjkyLDMuNzYsMi4xMywzLjQ2LDUuMThsLTExLjY1LTQuMjJoMFpNMTMuNzEsMjAuOTVjMC0uNzkuNDItMS41NCwxLjEzLTIuMTcuNzUsMS4wOSwyLjA1LDIuMDUsNC4wOSwyLjcxbDQuNDIsMS40Ni0yLjQ2LDIuMzgtNC4zNC0xLjQyYy0yLS42Ny0yLjg0LTEuNjctMi44NC0yLjk2TTI2LjgyLDQyLjg3YzkuMTgtNi4wOSwxNC4xMS0xMC4yMywxNC4xMS0xNS4zMiwwLTMuMzgtMi01LjI2LTYuNDMtNi43MmwtMy4zNC0xLjEzLDkuMTQtOC43Ny0xLjg0LTEuOTYtMi43MSwyLjM4LTEyLjgxLTQuMjJjLTMuOTcsMS4yOS04Ljk3LDUuMDktOC45Nyw4Ljg5LDAsLjQyLjA0LjgzLjE3LDEuMjktMy4zLDEuODgtNC42MywzLjYzLTQuNjMsNS44LDAsMi4wNSwxLjA5LDQuMDksNC41NSw1LjIybDIuNzUuOTItOS41Miw5LjE0LDEuODQsMS45NiwyLjk2LTIuNzEsMTQuNzMsNS4yMmgwWiIvPjwvc3ZnPg==";

function evmNetwork(
	id: string,
	chainId: string,
	name: string,
	feeAsset: string,
	explorerName: string,
	explorerHost: string,
	usdt: boolean,
): StablecoinNetworkOption {
	return {
		id,
		family: "evm",
		chainId,
		name,
		feeAsset,
		explorerName,
		explorerTxUrl: `https://${explorerHost}/tx/{tx}`,
		expectedWaitSeconds: 30,
		paymentUriVerified: false,
		assets: usdt
			? [
					{ symbol: "USDC", assetId: `${id}:usdc`, decimals: 6 },
					{ symbol: "USDT", assetId: `${id}:usdt`, decimals: 6 },
				]
			: [{ symbol: "USDC", assetId: `${id}:usdc`, decimals: 6 }],
		walletConnectProjectId: "demo",
	};
}

const SOLANA_NETWORK: StablecoinNetworkOption = {
	id: "solana",
	family: "solana",
	chainId: "solana:mainnet",
	name: "Solana",
	feeAsset: "SOL",
	explorerName: "Solscan",
	explorerTxUrl: "https://solscan.io/tx/{tx}",
	expectedWaitSeconds: 30,
	paymentUriVerified: false,
	assets: [
		{ symbol: "USDC", assetId: "solana:usdc", decimals: 6 },
		{ symbol: "USDT", assetId: "solana:usdt", decimals: 6 },
	],
	walletConnectProjectId: "demo",
};

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{
		type: "stablecoin",
		currency: "USD",
		networks: [
			evmNetwork(
				"base",
				"8453",
				"Base",
				"ETH",
				"Basescan",
				"basescan.org",
				false,
			),
			evmNetwork(
				"ethereum",
				"1",
				"Ethereum",
				"ETH",
				"Etherscan",
				"etherscan.io",
				true,
			),
			evmNetwork(
				"polygon",
				"137",
				"Polygon",
				"POL",
				"Polygonscan",
				"polygonscan.com",
				false,
			),
			evmNetwork(
				"arbitrum",
				"42161",
				"Arbitrum",
				"ETH",
				"Arbiscan",
				"arbiscan.io",
				false,
			),
			evmNetwork(
				"optimism",
				"10",
				"Optimism",
				"ETH",
				"Optimistic Etherscan",
				"optimistic.etherscan.io",
				false,
			),
			SOLANA_NETWORK,
		],
	},
];

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

export function createDemoCheckout(
	getAmountCents: () => number = () => 1150,
	onMobileMoneySucceeded: () => void = () => {},
): {
	client: CheckoutClient;
	wallets: readonly StablecoinFamilyClient[];
} {
	let attempt: StablecoinAttemptView | null = null;
	let sentAt: number | null = null;
	let manualTimer: number | undefined;
	let currency = "KES";
	let mobileMoneyTimer: number | undefined;

	function markSent(txId: string) {
		if (!attempt || sentAt !== null) return;
		sentAt = Date.now();
		attempt = { ...attempt, txId };
		clearTimeout(manualTimer);
	}

	function stageAt(now: number): StablecoinAttemptStage {
		if (sentAt === null) return "awaiting_transfer";
		const elapsed = now - sentAt;
		if (elapsed < DETECTED_MS) return "awaiting_transfer";
		if (elapsed < DETECTED_MS + CONFIRMING_MS) return "detected";
		if (elapsed < DETECTED_MS + CONFIRMING_MS * 2) return "confirming";
		return "succeeded";
	}

	const transport: CheckoutTransport = {
		async paymentOptions() {
			return { currency, options: OPTIONS };
		},
		async switchCurrency(next) {
			currency = next;
		},
		async pay({ selection }) {
			if (selection.type === "mobile_money") {
				clearTimeout(mobileMoneyTimer);
				mobileMoneyTimer = window.setTimeout(
					onMobileMoneySucceeded,
					MOBILE_MONEY_MS,
				);
				return { nextAction: { type: "approve_on_phone" } };
			}
			const solana = selection.network === SOLANA_NETWORK.id;
			const now = Date.now();
			const amount = String(getAmountCents() * 10_000 + RESERVATION);
			sentAt = null;
			clearTimeout(manualTimer);
			attempt = {
				id: `att_demo_${now}`,
				stage: "awaiting_transfer",
				network: selection.network,
				asset: selection.asset,
				amount,
				remaining: amount,
				decimals: 6,
				address: solana ? DEMO_SOLANA_ADDRESS : DEMO_ADDRESS,
				paymentUri: null,
				expiresAt: new Date(now + EXPIRES_MS).toISOString(),
				serverTime: new Date(now).toISOString(),
				txId: null,
				networkDelayed: false,
			};
			if (selection.channel === "manual") {
				manualTimer = window.setTimeout(
					() => markSent(solana ? DEMO_SOLANA_TX : DEMO_TX),
					MANUAL_SEND_MS,
				);
			}
			return { nextAction: { type: "send_transfer", attempt } };
		},
		async attempt() {
			if (!attempt) return null;
			const now = Date.now();
			const stage = stageAt(now);
			return {
				...attempt,
				stage,
				remaining: stage === "awaiting_transfer" ? attempt.amount : "0",
				serverTime: new Date(now).toISOString(),
			};
		},
		async reportTransaction() {},
	};

	function wallet(id: string, name: string, icon: string): WalletInfo {
		return { id, name, icon, via: "injected" };
	}
	const walletConnect: WalletInfo = {
		id: "walletconnect",
		name: "WalletConnect",
		icon: WALLETCONNECT_ICON,
		via: "walletconnect",
	};

	function demoConnector(
		family: "evm" | "solana",
		wallets: readonly WalletInfo[],
		account: string,
		txId: string,
	): WalletConnector {
		return {
			family,
			discover(onChange) {
				onChange(wallets);
				return () => {};
			},
			async connect(input, signal) {
				if (input.walletId === walletConnect.id) {
					input.onPairing?.({
						uri: "wc:7f6e4d2c1b0a9f8e7d6c5b4a3f2e1d0c@2?relay-protocol=irn&symKey=demo",
						links: [],
					});
				}
				await delay(CONNECT_MS, signal);
				return {
					walletId: input.walletId,
					account,
					chainId: input.network.chainId,
				};
			},
			watch() {
				return () => {};
			},
			async ensureNetwork() {},
			async send(_input, signal) {
				await delay(SEND_MS, signal);
				markSent(txId);
				return { txId };
			},
			async disconnect() {},
		};
	}

	const evm = demoConnector(
		"evm",
		[
			wallet("metamask", "MetaMask", METAMASK_ICON),
			wallet("coinbase", "Coinbase Wallet", COINBASE_ICON),
			wallet("rabby", "Rabby", RABBY_ICON),
			walletConnect,
		],
		"0x52bF4e1C7a9D03e6B8c2F15aD4E7093b6C1f8A2d",
		DEMO_TX,
	);
	const solanaConnector = demoConnector(
		"solana",
		[
			wallet("phantom", "Phantom", PHANTOM_ICON),
			wallet("solflare", "Solflare", SOLFLARE_ICON),
		],
		"9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
		DEMO_SOLANA_TX,
	);

	return {
		client: createCheckoutClient({ transport }),
		wallets: [
			{ family: "evm", connector: evm },
			{ family: "solana", connector: solanaConnector },
		],
	};
}
