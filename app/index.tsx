import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Redirect } from 'expo-router';
import { getLoggedInAccount } from '../database/account';

export default function Index() {
  const [signedIn,setSignedIn]=useState<boolean|null>(null);
  useEffect(()=>{
    getLoggedInAccount()
      .then(account=>setSignedIn(!!account))
      .catch(()=>setSignedIn(false));
  },[]);
  if(signedIn===null){
    return <View style={{flex:1,alignItems:'center',justifyContent:'center',backgroundColor:'#fff'}}>
      <ActivityIndicator size="large" color="#164996"/>
    </View>;
  }
  return <Redirect href={signedIn?'/tabs/list':'/signIn'} />;
}
