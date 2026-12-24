import { authErrorResponse, requireUser } from "@/lib/auth";
import { listComputerApps, listComputerCalls } from "@/lib/computer-apps";
import { listComputers, listSetups, listUnclaimed } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const computers = listComputers(user.id).map(computer => ({ ...computer, apps: listComputerApps(user.id, computer.id), calls: listComputerCalls(computer.id) }));
    return Response.json({ computers, unclaimed: listUnclaimed(user.id), setups: listSetups(user.id) });
  } catch (error) { return authErrorResponse(error); }
}
