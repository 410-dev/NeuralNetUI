import { authErrorResponse, requireAdmin } from "@/lib/auth";
import { deletePlan, getPlan, logPlanChange, savePlan } from "@/lib/plans";
export const runtime="nodejs";export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
export async function PUT(request:Request,context:Context){try{const actor=requireAdmin(request),{id}=await context.params,before=getPlan(id),plan=savePlan(await request.json(),id);logPlanChange(actor,"plan.update",before,plan);return Response.json({plan});}catch(error){return authErrorResponse(error);}}
export async function DELETE(request:Request,context:Context){try{const actor=requireAdmin(request),{id}=await context.params,before=getPlan(id);deletePlan(id);logPlanChange(actor,"plan.delete",before);return Response.json({deleted:true});}catch(error){return authErrorResponse(error);}}
