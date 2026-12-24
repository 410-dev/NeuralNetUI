import { authErrorResponse, requireUser } from "@/lib/auth";
import { revokeComputerApp } from "@/lib/computer-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ends one app's access to a computer. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string; grant: string }> }) {
  try { const { id, grant } = await params; revokeComputerApp(requireUser(request).id, id, grant); return Response.json({ ok: true }); }
  catch (error) { return authErrorResponse(error); }
}
