"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { artifactHtmlWithStorage, artifactStorageEntries } from "@/lib/artifact-html";
import { artifactKey, readStored, writeStored } from "@/lib/browser-store";
import { useA2uiChatId } from "./a2ui-surface";

export function HtmlArtifactFrame({content,title,enabled,accountId,artifactId,ko,policyError=false}:{content:string;title:string;enabled:boolean;accountId:string;artifactId:string;ko:boolean;policyError?:boolean}){
  const frame=useRef<HTMLIFrameElement>(null),[ready,setReady]=useState(false),[storageError,setStorageError]=useState("");
  const key=artifactKey(accountId,artifactId);
  // What an artifact made in a chat saves goes with that chat; a stored file's data stays with the file.
  const chatId=useA2uiChatId(),owner=artifactId.startsWith("event:")?chatId:undefined;
  useEffect(()=>{
    if(!enabled){setReady(false);return;}
    const onMessage=(event:MessageEvent)=>{
      if(event.source!==frame.current?.contentWindow||event.data?.type!=="nnui-artifact-storage")return;
      const entries=artifactStorageEntries(event.data.entries);
      if(!entries)return;
      if(writeStored(key,JSON.stringify(entries),owner))setStorageError("");
      else setStorageError(ko?"아티팩트 Local Storage를 저장할 수 없습니다. 브라우저 저장 공간을 확인해 주세요.":"Artifact Local Storage could not be saved. Check browser storage space.");
    };
    window.addEventListener("message",onMessage);
    setReady(true);
    return()=>window.removeEventListener("message",onMessage);
  },[enabled,key,ko,owner]);
  const html=useMemo(()=>{
    if(!enabled)return content;
    let entries:Record<string,string>={};
    try{entries=artifactStorageEntries(JSON.parse(readStored(key)||"{}"))||{};}
    catch{/* Not readable: the preview starts empty. */}
    return artifactHtmlWithStorage(content,entries);
  },[content,enabled,key]);
  return <div className="artifact-html-shell">{!enabled&&<div className="artifact-policy-note">{policyError?(ko?"실행 정책을 확인하지 못해 스크립트를 차단했습니다.":"Scripts were blocked because the execution policy could not be checked."):(ko?"현재 플랜에서 JavaScript와 Local Storage 실행이 꺼져 있습니다.":"JavaScript and Local Storage are disabled for this plan.")}</div>}{storageError&&<div className="artifact-policy-note error" role="alert">{storageError}</div>}{(!enabled||ready)&&<iframe ref={frame} className="artifact-html-frame" title={title} sandbox={enabled?"allow-scripts allow-forms allow-modals allow-popups":"allow-forms allow-modals"} srcDoc={html}/>}</div>;
}
