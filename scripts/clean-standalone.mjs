// Next.js traces files the server code may open, and with them this machine's data folder: accounts, keys and chats.
// The build must never carry it. outputFileTracingExcludes does not reach instrumentation.ts, so it is removed here.
import { rm } from "node:fs/promises";
import path from "node:path";

for (const name of ["data", "secrets", "disks"]) await rm(path.join(process.cwd(), ".next", "standalone", name), { recursive: true, force: true });
