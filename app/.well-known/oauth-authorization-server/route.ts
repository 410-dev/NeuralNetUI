import { serverMetadata } from "@/lib/computer-apps";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => Response.json(serverMetadata(publicOrigin(request)), { headers: { "Access-Control-Allow-Origin": "*" } });
