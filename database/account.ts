import { supabase } from '../lib/supabase';
import * as Network from 'expo-network';
import { cacheCurrentAccount, getCachedCurrentAccount, clearCachedCurrentAccount, saveLocalAccounts, LocalAccount } from './offline';
import { saveOfflineLogin, verifyOfflineLogin } from './offlineAuth';

export type AccountType='user'|'admin';
export type Account={id:string;name:string;email:string;username:string;accountType:AccountType;pending?:number};
export type LoginResult={success:boolean;account?:Account;message?:string;offline?:boolean};
type Row={id:string;name:string;email:string;username:string;role:AccountType};
// Keeps the just-authenticated account available during navigation, without waiting for SQLite.
let lastAuthenticatedAccount: Account | null = null;
const map=(r:Row):Account=>({id:r.id,name:r.name,email:r.email,username:r.username,accountType:r.role});
const toLocal=(a:Account):LocalAccount=>({...a});
export function validateUsername(v:string):string|null{if(!v.trim())return'Username is required.';if(v.length<4)return'Username must contain at least 4 characters.';if(!/^[a-zA-Z0-9_]+$/.test(v))return'Username can only contain letters, numbers and underscores.';return null;}
export function validatePassword(v:string):string|null{if(!v)return'Password is required.';if(v.length<8)return'Password must contain at least 8 characters.';if(!/[A-Z]/.test(v))return'Password must contain an uppercase letter.';if(!/[a-z]/.test(v))return'Password must contain a lowercase letter.';if(!/[0-9]/.test(v))return'Password must contain a number.';return null;}
export async function registerAccount(name:string,email:string,username:string,password:string):Promise<void>{const u=validateUsername(username);if(u)throw new Error(u);const p=validatePassword(password);if(p)throw new Error(p);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))throw new Error('Enter a valid email address.');const{error}=await supabase.auth.signUp({email:email.trim(),password,options:{data:{name:name.trim(),username:username.trim().toLowerCase()}}});if(error)throw error;}
function isNetworkFailure(error: unknown): boolean {
 const value=error as {name?:string;message?:string;status?:number}|null;
 const name=value?.name??'';
 const message=value?.message??'';
 return name==='AuthRetryableFetchError'||name==='AbortError'||name==='UnknownHostException'||value?.status===0||
  /fetch failed|failed to fetch|unknownhostexception|unable to resolve host|no address associated with hostname|name or service not known|temporary failure in name resolution|dns|network request failed|network error|connection (?:refused|lost)|internet connection|timed out|aborted/i.test(message);
}
async function offlineLogin(email:string,password:string):Promise<LoginResult>{
 try{
  const account=await verifyOfflineLogin(email,password);
  if(!account)return{success:false,message:'No offline sign-in is saved for this account on this device yet. After installing this version, connect to the internet and sign in successfully once. Offline sign-in expires after 30 days.'};
  // Keep any previously persisted Supabase session. Offline verification is
  // local-only; clearing the server refresh token here prevents reconnection.
  lastAuthenticatedAccount=account;
  void cacheCurrentAccount(toLocal(account)).catch(error=>console.warn('Could not cache offline account:',error));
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
  const network=await Promise.race([
   Network.getNetworkStateAsync(),
   new Promise<null>(resolve=>setTimeout(()=>resolve(null),250)),
  ]);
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
  // Password authentication already succeeded. Keep the persisted refresh token:
  // a temporary profile/API/RLS failure must not destroy the server session.
  return{success:false,message:error?.message||'Your profile could not be loaded. Your server session was kept; reconnect and try again.'};
 }
 const account=map(data as Row);
 // SQLite caching is useful for later offline access, but it should not delay
 // a login that Supabase has already approved.
 lastAuthenticatedAccount=account;
 // Local SQLite startup/migrations must never hold the sign-in spinner open.
 void cacheCurrentAccount(toLocal(account)).catch(error=>console.warn('Could not cache current account:',error));
 // Save the offline verifier in the background. The server has already authenticated
 // the user, so password derivation must not delay navigation into the app.
 // PBKDF2 is intentionally deferred until after the screen transition so its
 // CPU work does not compete with the user's first interaction in the app.
 void saveOfflineLogin(normalizedEmail,password,account).catch(error=>{
  console.warn('Could not save offline sign-in credentials:',error);
 });
 return{success:true,account,offline:false};
}
export async function getLoggedInAccount():Promise<Account|null>{
 // After login, return the in-memory account immediately. SQLite persistence is
 // deliberately background work and must not block the first screen transition.
 if(lastAuthenticatedAccount)return{...lastAuthenticatedAccount};
 try {
  const{data,error}=await supabase.auth.getSession();
  if(!error&&data.session?.user){
   const cached=await getCachedCurrentAccount();
   if(cached?.id===data.session.user.id){
    const account:Account={id:cached.id,name:cached.name,email:cached.email,username:cached.username,accountType:cached.accountType};
    lastAuthenticatedAccount=account;
    return account;
   }
   const{data:profile,error:profileError}=await supabase.from('profiles').select('id,name,email,username,role').eq('id',data.session.user.id).single();
   if(!profileError&&profile){
    const account=map(profile as Row);
    lastAuthenticatedAccount=account;
    void cacheCurrentAccount(toLocal(account)).catch(cacheError=>console.warn('Could not cache current account:',cacheError));
    return account;
   }
  }
 } catch { /* Offline: use the last profile saved after a successful login. */ }
 const cached=await getCachedCurrentAccount();
 if(!cached)return null;
 const account:Account={id:cached.id,name:cached.name,email:cached.email,username:cached.username,accountType:cached.accountType};
 lastAuthenticatedAccount=account;
 return account;
}
export async function clearUserSession():Promise<void>{
 const{error}=await supabase.auth.signOut({scope:'local'});
 if(error)throw error;
 lastAuthenticatedAccount=null;
 await clearCachedCurrentAccount();
}
export async function getAccounts():Promise<Account[]>{
 const{data,error}=await supabase.from('profiles').select('id,name,email,username,role').order('created_at',{ascending:false});
 if(error)throw error;
 const accounts=(data??[]).map(r=>map(r as Row));
 // Return the server result immediately; persisting the offline copy is secondary.
 void saveLocalAccounts(accounts).catch(cacheError=>console.warn('Could not cache account list:',cacheError));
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

export async function hasServerSession(expectedUserId?:string):Promise<boolean>{
 try{
  const{data:stored,error:storedError}=await supabase.auth.getSession();
  if(storedError||!stored.session?.access_token||!stored.session.user?.id)return false;
  if(expectedUserId&&stored.session.user.id!==expectedUserId)return false;
  // getSession() only reads local storage. getUser() verifies the token with
  // Supabase, so a stale access token is not mistaken for an online session.
  const{data,error}=await supabase.auth.getUser();
  return !error&&Boolean(data.user?.id)&&(!expectedUserId||data.user?.id===expectedUserId);
 }catch{return false;}
}

// Revalidate the persisted server session after connectivity returns. All
// callers share one recovery operation to avoid racing refresh-token rotation.
// The operation returns the authenticated user ID; each caller independently
// checks that ID against the local account it intends to sync.
let reconnectCheck:Promise<string|null>|null=null;

// Supabase JS 2.119.2 caches transient refresh failures for 60 seconds.
// Issue supabase/supabase-js#2767 documents that even getSession(),
// getUser(), refreshSession(), and stop/startAutoRefresh cannot retry during
// that window. The upstream reconnect() fix is still an unmerged PR, so
// this narrowly clears only the SDK's cached *retryable transport* failure
// after our own health probe confirms the server is reachable.
let lastRefreshRecoveryResetAt=0;
function clearCachedRetryableRefreshFailure():void{
 const authInternals=supabase.auth as unknown as {
  lastRefreshFailure?:{result?:{error?:{name?:string;status?:number;message?:string}}}|null;
 };
 const error=authInternals.lastRefreshFailure?.result?.error;
 if(!error)return;
 const retryable=error.name==='AuthRetryableFetchError'||error.status===0||
  /network request failed|failed to fetch|network error|connection (?:refused|lost)|timed out|aborted/i.test(error.message??'');
 if(!retryable)return;
 const now=Date.now();
 // Bound manual retries if Android emits repeated/early connectivity events.
 if(now-lastRefreshRecoveryResetAt<15_000)return;
 lastRefreshRecoveryResetAt=now;
 authInternals.lastRefreshFailure=null;
}
export async function restoreServerSession(expectedUserId?:string):Promise<boolean>{
 if(!reconnectCheck){
  reconnectCheck=(async():Promise<string|null>=>{
   try{
    if(!await isServerReachable())return null;
    // A confirmed online connection is the safe point to bypass Supabase's
    // cached transient-offline refresh failure (not an invalid/revoked token).
    clearCachedRetryableRefreshFailure();
    const{data:stored,error:storedError}=await supabase.auth.getSession();
    if(storedError||!stored.session?.refresh_token||!stored.session.user?.id)return null;

    // Do not rotate a refresh token unnecessarily. Verify the current token
    // first, and only refresh it if Supabase rejects it.
    const{data:current,error:userError}=await supabase.auth.getUser();
    if(!userError&&current.user?.id)return current.user.id;
    // A transient network failure is not evidence that the refresh token is
    // invalid. Do not rotate a refresh token when the verification request
    // merely failed to reach Auth.
    if(userError&&isNetworkFailure(userError))return null;

    const{data:refreshed,error:refreshError}=await supabase.auth.refreshSession();
    if(refreshError||!refreshed.session?.user?.id)return null;
    const{data:verified,error:verifiedError}=await supabase.auth.getUser();
    if(verifiedError||!verified.user?.id)return null;
    return verified.user.id;
   }catch{return null;}
  })();
 }
 const pending=reconnectCheck;
 try{
  const authenticatedUserId=await pending;
  return Boolean(authenticatedUserId)&&(!expectedUserId||authenticatedUserId===expectedUserId);
 }finally{
  if(reconnectCheck===pending)reconnectCheck=null;
 }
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
