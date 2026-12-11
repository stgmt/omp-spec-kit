import { guardedDeliveryFetch } from "./delivery-live-guards.mjs";

// `spec-graph-sync` is a subprocess in the fallback path. Guard its real
// fetch implementation so every MCP/YouTrack write and retry is checked.
globalThis.fetch = guardedDeliveryFetch();
