import {invoke,isTauri} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
export interface UpdateInfo {configured:boolean;available:boolean;version:string;notes:string;endpoint:string;message:string;private_access:boolean}
const browserInfo:UpdateInfo={configured:false,available:false,version:'',notes:'',endpoint:'',message:'App updates are available in the installed desktop app.',private_access:false};
export const updateConfig=()=>isTauri()?invoke<UpdateInfo>('updates_config'):Promise.resolve(browserInfo);
export const checkUpdates=(interactive=true)=>isTauri()?invoke<UpdateInfo>('updates_check',{interactive}):Promise.resolve(browserInfo);
export async function setUpdateFeed(endpoint:string){
 if(!isTauri())throw new Error(browserInfo.message);
 return invoke<UpdateInfo>('updates_set_feed',{endpoint});
}
export async function installUpdate(version:string){
 if(!isTauri())throw new Error(browserInfo.message);
 return invoke<void>('updates_install',{version});
}
export async function setUpdateToken(token:string){
 if(!isTauri())throw new Error(browserInfo.message);
 return invoke<UpdateInfo>('updates_set_token',{token});
}
export async function watchUpdateProgress(onProgress:(received:number,total?:number)=>void){
 if(!isTauri())return ()=>{};
 return listen<{received:number;total?:number}>('update-progress',event=>onProgress(event.payload.received,event.payload.total));
}
