import { authErrorResponse, requireAdmin } from "@/lib/auth";
import { listPlans, logPlanChange, savePlan } from "@/lib/plans";

export const runtime="nodejs";export const dynamic="force-dynamic";
export async function GET(request:Request){try{requireAdmin(request);return Response.json({plans:listPlans()});}catch(error){return authErrorResponse(error);}}
export async function POST(request:Request){try{const actor=requireAdmin(request),plan=savePlan(await request.json());logPlanChange(actor,"plan.create",undefined,plan);return Response.json({plan},{status:201});}catch(error){return authErrorResponse(error);}}
