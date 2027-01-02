import { authErrorResponse, endManagedAccess, requireAdmin } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** Signs an account out everywhere and ends the access of the apps connected to its computers. */
export async function DELETE(request: Request, context: Context) {
  try { const actor = requireAdmin(request), { id } = await context.params; return Response.json(endManagedAccess(actor, id)); }
  catch (error) { return authErrorResponse(error); }
}
