import { authErrorResponse, requireUser } from "@/lib/auth";
import { listMcpConnections } from "@/lib/mcp";
import { mcpProviderId } from "@/lib/tools/catalog";
import { isToolLevel } from "@/lib/tools/levels";
import { accountLevels, forgetTool, removedTools, replaceTool, setAccountLevel, ToolboxError, toolUse } from "@/lib/toolbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const overview = (userId: string) => {
  const connected = listMcpConnections(userId).map(item => ({ id: mcpProviderId(item.id), name: item.name, kind: item.kind ?? "user", enabled: item.enabled, use: toolUse(userId, mcpProviderId(item.id)) }));
  return { levels: accountLevels(userId), connected, removed: removedTools(userId) };
};

/** The account's toolbox: default levels, connected tools and where they are used, and removed tools' places. */
export async function GET(request: Request) {
  try { return Response.json(overview(requireUser(request).id), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return authErrorResponse(error); }
}

/** One change: a default level, a removed tool's place taken by a connected one, or a removed tool forgotten. */
export async function POST(request: Request) {
  try {
    const user = requireUser(request), body = await request.json() as Record<string, unknown>, toolId = String(body.toolId || "");
    if (body.action === "level") {
      if (body.level !== null && !isToolLevel(body.level)) throw new ToolboxError("권한 값이 올바르지 않습니다.");
      setAccountLevel(user.id, toolId, body.level);
    } else if (body.action === "replace") {
      const connectionId = String(body.withId || "").replace(/^mcp:/, "");
      replaceTool(user.id, connectionId, { toolId, keepPermissions: body.keepPermissions === true });
    } else if (body.action === "forget") forgetTool(user.id, toolId);
    else throw new ToolboxError("알 수 없는 요청입니다.");
    return Response.json(overview(user.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return authErrorResponse(error); }
}
