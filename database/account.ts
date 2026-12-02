import { supabase } from '../lib/supabase';
import { cacheCurrentAccount, getCachedCurrentAccount, clearCachedCurrentAccount, saveLocalAccounts, LocalAccount } from './offline';

export type AccountType='user'|'admin';
export type Account={id:string;name:string;email:string;username:string;accountType:AccountType;pending?:number};
export type LoginResult={success:boolean;account?:Account;message?:string};
type Row={id:string;name:string;email:string;username:string;role:AccountType};
const map=(r:Row):Account=>({id:r.id,name:r.name,email:r.email,username:r.username,accountType:r.role});
const toLocal=(a:Account):LocalAccount=>({...a});
export function validateUsername(v:string):string|null{if(!v.trim())return'Username is required.';if(v.length<4)return'Username must contain at least 4 characters.';if(!/^[a-zA-Z0-9_]+$/.test(v))return'Username can only contain letters, numbers and underscores.';return null;}
export function validatePassword(v:string):string|null{if(!v)return'Password is required.';if(v.length<8)return'Password must contain at least 8 characters.';if(!/[A-Z]/.test(v))return'Password must contain an uppercase letter.';if(!/[a-z]/.test(v))return'Password must contain a lowercase letter.';if(!/[0-9]/.test(v))return'Password must contain a number.';return null;}
export async function registerAccount(name:string,email:string,username:string,password:string):Promise<void>{
 const u=validateUsername(username);if(u)throw new Error(u);
 const p=validatePassword(password);if(p)throw new Error(p);
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))throw new Error('Enter a valid email address.');
 const started=Date.now();
 try{
  const{error}=await supabase.auth.signUp({email:email.trim(),password,options:{data:{name:name.trim(),username:username.trim().toLowerCase()}}});
  if(error)throw error;
  console.info(`[signup] Supabase Auth completed in ${Date.now()-started}ms`);
 }catch(error){
  console.warn(`[signup] Supabase Auth failed after ${Date.now()-started}ms`);
  throw error;
 }
}
export async function loginAccount(email:string,password:string):Promise<LoginResult>{
 if(!email.trim()||!password)return{success:false,message:'Enter your email and password.'};
 const{data:authData,error:authError}=await supabase.auth.signInWithPassword({email:email.trim(),password});
 if(authError)return{success:false,message:authError.message};
 const{data,error}=await supabase.from('profiles').select('id,name,email,username,role').eq('id',authData.user.id).single();
 if(error||!data){await supabase.auth.signOut();return{success:false,message:'Your profile could not be loaded. Please contact support.'};}
 const account=map(data as Row); await cacheCurrentAccount(toLocal(account)); return{success:true,account};
}
export async function getLoggedInAccount():Promise<Account|null>{
 // The cached profile is the local identity for offline screens. Do not make
 // every screen wait for auth.getUser(), which requires a network round trip.
 const cached=await getCachedCurrentAccount();
 if(cached)return{id:cached.id,name:cached.name,email:cached.email,username:cached.username,accountType:cached.accountType};
 try{
  const{data:sessionData}=await supabase.auth.getSession();
  const user=sessionData.session?.user;
  if(!user)return null;
  const{data,error}=await supabase.from('profiles').select('id,name,email,username,role').eq('id',user.id).single();
  if(error||!data)return null;
  const account=map(data as Row);await cacheCurrentAccount(toLocal(account));return account;
 }catch{return null;}
}
export async function hasActiveSession():Promise<boolean>{
 const{data,error}=await supabase.auth.getSession();
 return !error&&!!data.session;
}
export async function clearUserSession():Promise<void>{
 const{error}=await supabase.auth.signOut({scope:'local'});
 if(error)throw error;
 await clearCachedCurrentAccount();
}
export async function getAccounts():Promise<Account[]>{
 const{data,error}=await supabase.from('profiles').select('id,name,email,username,role').order('created_at',{ascending:false});
 if(error)throw error;
 const accounts=(data??[]).map(r=>map(r as Row));
 await saveLocalAccounts(accounts);
 return accounts;
}
async function getFunctionError(error: unknown): Promise<Error> {
 const fallback=error instanceof Error?error.message:'The server rejected the request.';
 const response=(error as {context?:Response}|null)?.context;
 if(response){try{const payload=await response.clone().json();if(typeof payload?.error==='string'&&payload.error.trim())return new Error(payload.error);if(typeof payload?.message==='string'&&payload.message.trim())return new Error(payload.message);}catch{}return new Error(`${fallback} (HTTP ${response.status})`);}
 return new Error(fallback);
}
export async function createAdminAccount(name:string,email:string,username:string,password:string,operationId?:string):Promise<string>{
 const n=name.trim(),e=email.trim().toLowerCase(),u=username.trim().toLowerCase();
 if(!n)throw new Error('Name is required.');
 const ve=validateUsername(u);if(ve)throw new Error(ve);
 const vp=validatePassword(password);if(vp)throw new Error(vp);
 const{data,error}=await supabase.functions.invoke('admin-accounts',{body:{action:'create',name:n,email:e,username:u,password,operationId}});
 if(error)throw await getFunctionError(error);if(data?.error)throw new Error(data.error);
 if(!data?.id)throw new Error('The server did not return the created account ID.');
 return String(data.id);
}
export async function updateAdminAccount(id:string,name:string,username:string):Promise<void>{
 const n=name.trim(),u=username.trim().toLowerCase();if(!n)throw new Error('Name is required.');
 const ve=validateUsername(u);if(ve)throw new Error(ve);
 const{data,error}=await supabase.functions.invoke('admin-accounts',{body:{action:'update',id,name:n,username:u}});
 if(error)throw await getFunctionError(error);if(data?.error)throw new Error(data.error);
}
export async function deleteAdminAccount(id:string):Promise<void>{
 const{data,error}=await supabase.functions.invoke('admin-accounts',{body:{action:'delete',id}});
 if(error)throw await getFunctionError(error);if(data?.error)throw new Error(data.error);
}

export async function isServerReachable(timeoutMs=1500):Promise<boolean>{
 const url=process.env.EXPO_PUBLIC_SUPABASE_URL;
 const key=process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
 if(!url||!key)return false;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const response=await fetch(`${url}/auth/v1/health`,{headers:{apikey:key},signal:controller.signal});
  return response.ok;
 }catch{return false;}finally{clearTimeout(timeout);}
}
