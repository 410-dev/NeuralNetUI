import { resourceMetadata } from "@/lib/computer-apps";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return Response.json(resourceMetadata(publicOrigin(request), (await params).id), { headers: { "Access-Control-Allow-Origin": "*" } });
}
