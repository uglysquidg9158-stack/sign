import { supabase } from '../lib/supabase';
import * as Network from 'expo-network';
import { cacheCurrentAccount, getCachedCurrentAccount, clearCachedCurrentAccount, saveLocalAccounts, LocalAccount } from './offline';
import { saveOfflineLogin, verifyOfflineLogin } from './offlineAuth';

export type AccountType='user'|'admin';
export type Account={id:string;name:string;email:string;username:string;accountType:AccountType;pending?:number};
export type LoginResult={success:boolean;account?:Account;message?:string;offline?:boolean};
type Row={id:string;name:string;email:string;username:string;role:AccountType};
const map=(r:Row):Account=>({id:r.id,name:r.name,email:r.email,username:r.username,accountType:r.role});
const toLocal=(a:Account):LocalAccount=>({...a});
export function validateUsername(v:string):string|null{if(!v.trim())return'Username is required.';if(v.length<4)return'Username must contain at least 4 characters.';if(!/^[a-zA-Z0-9_]+$/.test(v))return'Username can only contain letters, numbers and underscores.';return null;}
export function validatePassword(v:string):string|null{if(!v)return'Password is required.';if(v.length<8)return'Password must contain at least 8 characters.';if(!/[A-Z]/.test(v))return'Password must contain an uppercase letter.';if(!/[a-z]/.test(v))return'Password must contain a lowercase letter.';if(!/[0-9]/.test(v))return'Password must contain a number.';return null;}
export async function registerAccount(name:string,email:string,username:string,password:string):Promise<void>{const u=validateUsername(username);if(u)throw new Error(u);const p=validatePassword(password);if(p)throw new Error(p);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))throw new Error('Enter a valid email address.');const{error}=await supabase.auth.signUp({email:email.trim(),password,options:{data:{name:name.trim(),username:username.trim().toLowerCase()}}});if(error)throw error;}
function isNetworkFailure(error: unknown): boolean {
 const value=error as {name?:string;message?:string;status?:number}|null;
 const name=value?.name??'';
 const message=value?.message??'';
 return name==='AuthRetryableFetchError'||name==='AbortError'||value?.status===0||
  /failed to fetch|network request failed|network error|connection (?:refused|lost)|internet connection|timed out|aborted/i.test(message);
}
async function offlineLogin(email:string,password:string):Promise<LoginResult>{
 try{
  const account=await verifyOfflineLogin(email,password);
  if(!account)return{success:false,message:'No offline sign-in is saved for this account on this device yet. After installing this version, connect to the internet and sign in successfully once. Offline sign-in expires after 30 days.'};
  const{error:signOutError}=await supabase.auth.signOut({scope:'local'});
  if(signOutError)throw signOutError;
  await cacheCurrentAccount(toLocal(account));
  return{success:true,account,offline:true};
 }catch(error){
  console.warn('Offline sign-in could not read the secure credential:',error);
  return{success:false,message:'Offline sign-in is unavailable on this device. Connect to the internet and try again.'};
 }
}
export async function loginAccount(email:string,password:string):Promise<LoginResult>{
 const normalizedEmail=email.trim();
 if(!normalizedEmail||!password)return{success:false,message:'Enter your email and password.'};
 // Read the OS network state before contacting Supabase. A disconnected device
 // should go straight to local verification instead of waiting for fetch timeout.
 try{
  const network=await Promise.race([\n   Network.getNetworkStateAsync(),\n   new Promise<null>(resolve=>setTimeout(()=>resolve(null),2500)),\n  ]);
  if(network && (network.isConnected===false||network.isInternetReachable===false)){
   return offlineLogin(normalizedEmail,password);
  }
  // An undefined reachability value is not proof of being offline; try Supabase.
 }catch{
  // If the OS cannot determine reachability, let Supabase make the final decision.
 }
 let authUserId: string;
 try{
  const response=await supabase.auth.signInWithPassword({email:normalizedEmail,password});
  if(response.error){
   if(isNetworkFailure(response.error))return offlineLogin(normalizedEmail,password);
   return{success:false,message:response.error.message};
  }
  authUserId=response.data.user.id;
 }catch(error){
  if(isNetworkFailure(error))return offlineLogin(normalizedEmail,password);
  return{success:false,message:error instanceof Error?error.message:'Login could not be completed.'};
 }
 const{data,error}=await supabase.from('profiles').select('id,name,email,username,role').eq('id',authUserId).single();
 if(error||!data){
  if(error&&isNetworkFailure(error)){
   const cached=await offlineLogin(normalizedEmail,password);
   if(cached.success)return cached;
  }
  await supabase.auth.signOut({scope:'local'});
  return{success:false,message:'Your profile could not be loaded. Please contact support.'};
 }
 const account=map(data as Row);
 // SQLite caching is useful for later offline access, but it should not delay
 // a login that Supabase has already approved.
 await cacheCurrentAccount(toLocal(account));
 // Save the offline verifier in the background. The server has already authenticated
 // the user, so password derivation must not delay navigation into the app.
 void saveOfflineLogin(normalizedEmail,password,account).catch(error=>{
  console.warn('Could not save offline sign-in credentials:',error);
 });
 return{success:true,account,offline:false};
}
export async function getLoggedInAccount():Promise<Account|null>{
 try {
  // getSession reads the locally stored session. The login flow has already
  // authenticated online and cached this user's profile, so avoid another
  // network getUser() + profiles query during the immediate screen transition.
  const{data,error}=await supabase.auth.getSession();
  if(!error&&data.session?.user){
   const cached=await getCachedCurrentAccount();
   if(cached?.id===data.session.user.id){
    return{id:cached.id,name:cached.name,email:cached.email,username:cached.username,accountType:cached.accountType};
   }
   const{data:profile,error:profileError}=await supabase.from('profiles').select('id,name,email,username,role').eq('id',data.session.user.id).single();
   if(!profileError&&profile){const account=map(profile as Row);await cacheCurrentAccount(toLocal(account));return account;}
  }
 } catch { /* Offline: use the last profile saved after a successful login. */ }
 const cached=await getCachedCurrentAccount();
 return cached?{id:cached.id,name:cached.name,email:cached.email,username:cached.username,accountType:cached.accountType}:null;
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

export async function isServerReachable():Promise<boolean>{
 const url=process.env.EXPO_PUBLIC_SUPABASE_URL;
 const key=process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
 if(!url||!key)return false;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),5000);
 try{
  const response=await fetch(`${url}/auth/v1/health`,{headers:{apikey:key},signal:controller.signal});
  return response.ok;
 }catch{return false;}finally{clearTimeout(timeout);}
}
