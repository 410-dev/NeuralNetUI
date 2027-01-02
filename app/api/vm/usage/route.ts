import { authErrorResponse, requireUser } from "@/lib/auth";
import { countComputerCalls, listComputerCallLog } from "@/lib/computer-calls";
import { listComputers, outdatedComputer, type ComputerUsage } from "@/lib/computers";
import { isLinked, vmBaseUrl, vmConnection, vmFetch, vmHeaders } from "@/lib/vm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The computer's dashboard: what it is, how busy it is now, and the requests it received. */
export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const vm = vmConnection(user.id, true);
    if (!vm) return Response.json({ connected: false });
    const linked = isLinked(vm.url) ? listComputers(user.id).find(computer => computer.connectionId === vm.id) : undefined;
    const answer = { connected: true, name: linked?.name || vm.name, enabled: vm.enabled, calls: listComputerCallLog(vm.id), callsToday: countComputerCalls(vm.id, 86_400_000), ...(linked ? { computer: linked } : {}) };
    if (linked && !linked.online) return Response.json({ ...answer, online: false });
    if (linked?.outdated) return Response.json({ ...answer, online: true, outdated: true });
    try {
      const response = await vmFetch(vm, 4 * 1024 * 1024)(`${vmBaseUrl(vm.url)}/usage`, { headers: vmHeaders(vm), signal: AbortSignal.timeout(12_000) });
      if (response.status === 404) { await response.body?.cancel(); return Response.json({ ...answer, online: true, outdated: true }); }
      if (!response.ok) await response.body?.cancel().catch(() => undefined);
      if (!response.ok) return Response.json({ ...answer, online: true, error: `The computer answered ${response.status}.` });
      const usage = await response.json() as ComputerUsage;
      return Response.json({ ...answer, online: true, outdated: outdatedComputer(usage.server_version), usage });
    } catch (error) { return Response.json({ ...answer, online: Boolean(linked), error: error instanceof Error ? error.message : String(error) }); }
  } catch (error) { return authErrorResponse(error); }
}
