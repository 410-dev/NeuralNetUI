import { addColumn, type Migration } from "./index.ts";

/** Why a reply ended early: cut off at the output limit ("length") or by the provider's filter ("content_filter"). */
export const finishReasons: Migration = { version: 59, name: "finish reasons", up: connection => addColumn(connection, "messages", "finish_reason", "TEXT") };
