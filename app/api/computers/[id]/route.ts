import { authErrorResponse, requireUser } from "@/lib/auth";
import { removeComputer, updateComputer } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  try { updateComputer(requireUser(request).id, (await params).id, await request.json() as Record<string, unknown>); return Response.json({ ok: true }); }
  catch (error) { return authErrorResponse(error); }
}

export async function DELETE(request: Request, { params }: Context) {
  try { removeComputer(requireUser(request).id, (await params).id); return Response.json({ ok: true }); }
  catch (error) { return authErrorResponse(error); }
}
