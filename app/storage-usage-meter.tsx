"use client";

import { sizeText } from "@/lib/size-text";

export function StorageUsageMeter({used,total,label,ko}:{used:number;total:number;label:string;ko:boolean}){
  const percent=total?Math.min(100,used/total*100):0;const level=percent>=90?"danger":percent>=75?"warning":"normal";
  return <div className="storage-usage-line"><span className="storage-usage-percent" tabIndex={0}>{percent.toFixed(1)}%<span className="storage-usage-tooltip" role="tooltip"><strong>{label}</strong><small>{ko?"사용량":"Used"}<b>{sizeText(used)}</b></small><small>{ko?"남은 공간":"Remaining"}<b>{sizeText(Math.max(0,total-used))}</b></small><small>{ko?"전체 공간":"Total"}<b>{sizeText(total)}</b></small></span></span><i className={level} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(percent.toFixed(1))}><span style={{width:`${percent}%`}}/></i></div>;
}
