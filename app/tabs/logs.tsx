import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { supabase } from '../../lib/supabase';
import { useFocusEffect } from 'expo-router';
import { getLoggedInAccount, hasActiveSession, createAdminAccount, updateAdminAccount, deleteAdminAccount, isServerReachable } from '../../database/account';
import { addLog, finishCreate, finishDelete, finishOperation, getPendingOperations, getUnsyncedLogs, markAccountSynced, markLogsSynced, readLogs, saveRemoteLogs, setOperationError, type ActivityLog, type PendingOperation } from '../../database/offline';

export default function Logs() {
  const [logs,setLogs]=useState<ActivityLog[]>([]);
  const [pending,setPending]=useState<PendingOperation[]>([]);
  const [passwords,setPasswords]=useState<Record<string,string>>({});
  const [loading,setLoading]=useState(true);
  const [syncing,setSyncing]=useState(false);
  const [status,setStatus]=useState('Changes are saved on this device first.');
  const syncLock=useRef(false);

  const refresh=useCallback(async()=>{
    try{
      const account=await getLoggedInAccount();
      if(!account){setStatus('Sign in to view your activity logs.');setLoading(false);return;}
      // Render the local log immediately. A disconnected device should never
      // wait for a Supabase request just to show records already on SQLite.
      const [localItems,operations]=await Promise.all([
        readLogs(account.id,account.accountType==='admin'),
        getPendingOperations(account.id)
      ]);
      setLogs(localItems);setPending(operations);setLoading(false);

      if(!await hasActiveSession()){
        setStatus('Local records are available. Sign in while online to synchronize them.');
        return;
      }
      if(!await isServerReachable())return;
      let query=supabase.from('activity_logs')
        .select('client_id,user_id,action,details,created_at')
        .order('created_at',{ascending:false});
      if(account.accountType!=='admin')query=query.eq('user_id',account.id);
      const {data:remoteLogs,error}=await query;
      if(error)throw error;
      if(remoteLogs)await saveRemoteLogs(remoteLogs);
      const [updatedItems,updatedOperations]=await Promise.all([
        readLogs(account.id,account.accountType==='admin'),
        getPendingOperations(account.id)
      ]);
      setLogs(updatedItems);setPending(updatedOperations);
    }catch(error){
      console.warn('Could not refresh remote activity logs:',error);
      setLoading(false);
    }
  },[]);

  const sync=useCallback(async()=>{
    if(syncLock.current)return;
    syncLock.current=true;
    setSyncing(true);setStatus('Checking connection…');
    try {
      // Check reachability before touching auth or any Supabase endpoint.
      // The check is bounded to 1.5 seconds, so offline retries stay quick.
      if(!await isServerReachable()){
        setStatus('Offline. Your changes remain saved on this device and will be ready to sync when connected.');
        return;
      }
      const account=await getLoggedInAccount();
      if(!account)throw new Error('Your saved sign-in session is unavailable. Sign in again while online.');
      // getSession reads the persisted session locally. The Edge Function and
      // PostgREST verify the token on the actual write; an extra getUser call
      // here would add another network round trip without improving safety.
      const {data:sessionData}=await supabase.auth.getSession();
      if(!sessionData.session)throw new Error('Reconnect and sign in before synchronizing.');

      const operations=await getPendingOperations(account.id);
      const startingUnsynced=await getUnsyncedLogs(account.id);
      const hadWork=operations.length>0||startingUnsynced.length>0;
      let completed=0;
      let blocked=false;
      for(const op of operations){
        try{
          const payload=JSON.parse(op.payload);
          if(op.action==='create'){
            const password=passwords[String(op.id)]||'';
            if(!password){setStatus('Enter a password for each queued account creation before syncing.');blocked=true;break;}
            const serverId=await createAdminAccount(payload.name,payload.email,payload.username,password,payload.syncOperationId);
            await finishCreate(op.record_id,serverId);
            setPasswords(current=>{const next={...current};delete next[String(op.id)];return next;});
          }else if(op.action==='update'){
            await updateAdminAccount(op.record_id,payload.name,payload.username);
            await markAccountSynced(op.record_id);
          }else{
            await deleteAdminAccount(op.record_id);
            await finishDelete(op.record_id);
          }
          await finishOperation(op.id);completed++;
        }catch(error:any){
          const message=error?.message||'Synchronization failed.';
          await setOperationError(op.id,message);
          setStatus(`Sync paused: ${message}`);
          blocked=true;
          break;
        }
      }

      const unsynced=await getUnsyncedLogs(account.id);
      if(unsynced.length){
        const {error}=await supabase.from('activity_logs').upsert(
          unsynced.map(log=>({user_id:account.id,client_id:log.client_id,action:log.action,details:log.details,created_at:log.created_at})),
          {onConflict:'user_id,client_id',ignoreDuplicates:true}
        );
        if(error)throw error;
        await markLogsSynced(unsynced.map(log=>log.id));
      }
      if(hadWork)await addLog(account.id,'Synchronization',`Sync processed ${completed} queued account change(s).`);
      // Upload the synchronization event as well, if one was just created.
      const latest=await getUnsyncedLogs(account.id);
      if(latest.length){
        const {error}=await supabase.from('activity_logs').upsert(
          latest.map(log=>({user_id:account.id,client_id:log.client_id,action:log.action,details:log.details,created_at:log.created_at})),
          {onConflict:'user_id,client_id',ignoreDuplicates:true}
        );
        if(error)throw error;
        await markLogsSynced(latest.map(log=>log.id));
      }
      setStatus(blocked?
        `Sync partially completed. ${completed} account change(s) uploaded; remaining changes are still queued.`:
        hadWork?`Sync finished. ${completed} account change(s) uploaded.`:'Everything is synchronized.');
    }catch(error:any){
      setStatus(error?.message||'Could not synchronize. Your local changes are still saved.');
    }finally{
      syncLock.current=false;
      setSyncing(false);
      await refresh();
    }
  },[passwords,refresh]);

  const syncRef=useRef(sync);
  useEffect(()=>{syncRef.current=sync;},[sync]);
  useFocusEffect(useCallback(()=>{
    refresh().then(()=>syncRef.current());
  },[refresh]));
  useEffect(()=>{
    const interval=setInterval(()=>syncRef.current(),30000);
    const subscription=AppState.addEventListener('change',state=>{if(state==='active')syncRef.current();});
    return()=>{clearInterval(interval);subscription.remove();};
  },[]);

  return <View style={styles.container}>
    <Text style={styles.heading}>Activity Logs</Text>
    <Text style={styles.subtitle}>Account actions recorded on this device and synchronized with the server.</Text>
    <View style={styles.syncCard}>
      <View style={styles.statsRow}>
        <Text style={styles.stat}>Pending changes: {pending.length}</Text>
        <Text style={styles.stat}>Unsynced logs: {logs.filter(x=>!x.synced).length}</Text>
      </View>
      {pending.filter(op=>op.action==='create').map(op=>{
        const payload=JSON.parse(op.payload);
        return <View key={op.id} style={styles.passwordRow}>
          <Text style={styles.passwordLabel}>Password needed for {payload.email}</Text>
          <TextInput style={styles.passwordInput} placeholder="Set account password" placeholderTextColor="#777" secureTextEntry value={passwords[String(op.id)]||''} onChangeText={value=>setPasswords(current=>({...current,[String(op.id)]:value}))}/>
        </View>;
      })}
      <Text style={styles.status}>{status}</Text>
      <TouchableOpacity style={[styles.syncButton,syncing&&{opacity:.6}]} onPress={sync} disabled={syncing}>
        {syncing?<ActivityIndicator color="#fff"/>:<Text style={styles.syncButtonText}>↻ Sync Now</Text>}
      </TouchableOpacity>
    </View>
    <View style={styles.sectionRow}><Text style={styles.sectionTitle}>All Activity</Text><TouchableOpacity onPress={refresh}><Text style={styles.refresh}>Refresh</Text></TouchableOpacity></View>
    {loading?<ActivityIndicator size="large" color="#164996"/>:<ScrollView contentContainerStyle={styles.logList}>
      {logs.length===0?<Text style={styles.empty}>No activity has been recorded yet.</Text>:logs.map(log=><View key={log.id} style={styles.logCard}>
        <View style={styles.logTop}><Text style={styles.action}>{log.action}</Text><Text style={[styles.syncState,log.synced?styles.synced:styles.unsynced]}>{log.synced?'Synced':'On device'}</Text></View>
        <Text style={styles.details}>{log.details}</Text>
        <Text style={styles.date}>{new Date(log.created_at).toLocaleString()}</Text>
      </View>)}
    </ScrollView>}
  </View>;
}
const styles=StyleSheet.create({
 container:{flex:1,backgroundColor:'#fff',padding:20,paddingTop:55},
 heading:{fontSize:27,fontWeight:'bold',color:'#333'},
 subtitle:{color:'#555',marginTop:7,marginBottom:18,lineHeight:20},
 syncCard:{backgroundColor:'#e3e5e7',borderRadius:12,padding:15,marginBottom:22},
 statsRow:{flexDirection:'row',justifyContent:'space-between',flexWrap:'wrap',gap:8},
 stat:{color:'#333',fontWeight:'600',fontSize:12},
 passwordRow:{marginTop:12},
 passwordLabel:{color:'#333',fontSize:12,marginBottom:5},
 passwordInput:{backgroundColor:'#fff',borderRadius:8,padding:11,color:'#111'},
 status:{color:'#444',fontSize:12,marginTop:12,lineHeight:18},
 syncButton:{backgroundColor:'#164996',padding:14,borderRadius:9,alignItems:'center',marginTop:12,minHeight:48,justifyContent:'center'},
 syncButtonText:{color:'#fff',fontWeight:'bold',fontSize:15},
 sectionRow:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginBottom:12},
 sectionTitle:{fontSize:18,fontWeight:'bold',color:'#333'},
 refresh:{color:'#164996',fontWeight:'600'},
 logList:{paddingBottom:25},
 logCard:{backgroundColor:'#e3e5e7',borderRadius:10,padding:14,marginBottom:10},
 logTop:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},
 action:{color:'#242424',fontSize:15,fontWeight:'bold',flex:1},
 syncState:{fontSize:11,fontWeight:'700'},
 synced:{color:'#247343'},
 unsynced:{color:'#9a5a10'},
 details:{color:'#444',marginTop:7,lineHeight:19},
 date:{color:'#666',fontSize:11,marginTop:8},
 empty:{color:'#555',textAlign:'center',marginTop:30}
});
