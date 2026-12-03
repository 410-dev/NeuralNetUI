import { NextResponse } from "next/server";
import { authErrorResponse, requireAdmin } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { inferenceEndpoint, loadedModelIdentifier } from "@/lib/inference-control";
import { connectionForModel, connectionHeaders, envApiKey, hasModelResidency, lmStudioEndpoint, modelsEndpoint } from "@/lib/connection-drivers";
import { aliasBaseModel } from "@/lib/alias-base-model";
import { engineEndpoint, engineResidents, isEngineDriver } from "@/lib/engine-control";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    requireAdmin(request);
    const { modelId, aliasBaseModelId } = await request.json().catch(() => ({})) as { modelId?: string; aliasBaseModelId?: string };
    const config = await readConfig();
    const requested = config.models.find((candidate) => candidate.id === modelId) || config.models[0];
    const model = aliasBaseModel(requested, config.models, aliasBaseModelId) || requested;
    if (!model) return NextResponse.json({ ok: true, alreadyUnloaded: true });
    const connection = connectionForModel(config.connections, model);
    if (!connection) throw new Error("The model connection is unavailable.");
    // Hosted providers keep nothing loaded on our behalf.
    if (!hasModelResidency(connection.driver)) return NextResponse.json({ ok: true, alreadyUnloaded: true });
    const headers = { Accept: "application/json", ...connectionHeaders(connection, envApiKey(connection.driver)) };
    if (connection.driver === "lmstudio") {
      const listResponse = await fetch(modelsEndpoint("lmstudio", connection.baseUrl), { headers, signal: AbortSignal.timeout(30_000), cache: "no-store" });
      if (!listResponse.ok) throw new Error((await listResponse.text()) || `Model list failed with ${listResponse.status}`);
      const payload = await listResponse.json() as { models?: Array<{ key?: string; loaded_instances?: Array<{ id?: string }> }> };
      const remote = payload.models?.find((candidate) => candidate.key === model.sourceModel || candidate.key === model.id);
      const instanceIds = (remote?.loaded_instances || []).map((instance) => instance.id).filter((id): id is string => Boolean(id));
      if (!instanceIds.length) return NextResponse.json({ ok: true, alreadyUnloaded: true });
      for (const instanceId of instanceIds) { const response = await fetch(lmStudioEndpoint(connection.baseUrl, "unload"), { method: "POST", headers, body: JSON.stringify({ instance_id: instanceId }), signal: AbortSignal.timeout(300_000), cache: "no-store" }); if (!response.ok) throw new Error((await response.text()) || `Model unload failed with ${response.status}`); }
      return NextResponse.json({ ok: true });
    }
    if (isEngineDriver(connection.driver)) {
      // Basalt and Strata: unload the model (or the model an alias names) when the engine holds it.
      const listResponse = await fetch(engineEndpoint(connection.baseUrl, "models"), { headers, signal: AbortSignal.timeout(30_000), cache: "no-store" });
      if (!listResponse.ok) throw new Error((await listResponse.text()) || `Model list failed with ${listResponse.status}`);
      const resident = engineResidents(await listResponse.json()).find((item) => item.identifiers.includes(model.sourceModel || model.id) || item.identifiers.includes(model.id));
      if (!resident) return NextResponse.json({ ok: true, alreadyUnloaded: true });
      const response = await fetch(engineEndpoint(connection.baseUrl, "unload"), { method: "POST", headers, body: JSON.stringify({ model: resident.id }), signal: AbortSignal.timeout(300_000), cache: "no-store" });
      const detail = await response.text();
      if (response.status === 409) return NextResponse.json({ error: "모델이 요청을 처리 중이라 언로드할 수 없습니다. 잠시 후 다시 시도하세요." }, { status: 409 });
      if (!response.ok) throw new Error(detail || `Model unload failed with ${response.status}`);
      return NextResponse.json({ ok: true });
    }
    // OpenAI-compatible servers may not implement the optional status/unload endpoints; that is not an error.
    const unsupported = () => NextResponse.json({ ok: true, unsupported: true });
    let status: unknown;
    try {
      const statusResponse = await fetch(inferenceEndpoint(connection.baseUrl, "status"), { headers, signal: AbortSignal.timeout(30_000), cache: "no-store" });
      if (!statusResponse.ok) { await statusResponse.body?.cancel().catch(() => undefined); return unsupported(); }
      status = JSON.parse(await statusResponse.text());
    } catch { return unsupported(); }
    const modelPath = loadedModelIdentifier(status);
    if (!modelPath) return NextResponse.json({ ok: true, alreadyUnloaded: true });

    try {
      const response = await fetch(inferenceEndpoint(connection.baseUrl, "unload"), {
        method: "POST",
        headers,
        body: JSON.stringify({ model_path: modelPath }),
        signal: AbortSignal.timeout(300_000),
        cache: "no-store",
      });
      await response.text();
      if (!response.ok) return unsupported();
    } catch { return unsupported(); }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) return authErrorResponse(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "모델을 언로드하지 못했습니다." },
      { status: 502 },
    );
  }
}
