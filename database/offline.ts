import * as SQLite from 'expo-sqlite';

export type LocalAccount = {
  id: string; name: string; email: string; username: string;
  accountType: 'user' | 'admin'; pending?: number;
};
export type ActivityLog = {
  id: number; client_id: string; user_id: string; action: string;
  details: string; created_at: string; synced: number;
};
export type PendingOperation = {
  id: number; user_id: string; action: 'create' | 'update' | 'delete'; record_id: string;
  payload: string; created_at: string; last_error: string | null;
};

let database: Promise<SQLite.SQLiteDatabase> | undefined;
async function db() {
  if (!database) database = (async () => {
    const value = await SQLite.openDatabaseAsync('sign-offline.db');
    await value.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS app_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_accounts (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
        username TEXT NOT NULL, account_type TEXT NOT NULL, pending INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL,
        user_id TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL,
        created_at TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS pending_operations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL DEFAULT '', action TEXT NOT NULL,
        record_id TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
        last_error TEXT
      );
    `);
    // Upgrade databases created by earlier versions of this feature.
    const columns = await value.getAllAsync<{name:string}>('PRAGMA table_info(activity_logs)');
    if (!columns.some(c => c.name === 'client_id')) await value.execAsync("ALTER TABLE activity_logs ADD COLUMN client_id TEXT NOT NULL DEFAULT ''");
    if (!columns.some(c => c.name === 'user_id')) await value.execAsync("ALTER TABLE activity_logs ADD COLUMN user_id TEXT NOT NULL DEFAULT ''");
    await value.runAsync(`UPDATE activity_logs SET client_id='legacy-' || id WHERE client_id=''`);
    await value.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS activity_logs_client_id_unique ON activity_logs(client_id)');
    const operationColumns = await value.getAllAsync<{name:string}>('PRAGMA table_info(pending_operations)');
    if (!operationColumns.some(c => c.name === 'user_id')) await value.execAsync("ALTER TABLE pending_operations ADD COLUMN user_id TEXT NOT NULL DEFAULT ''");
    return value;
  })();
  return database;
}
function localId() { return 'local-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
export async function addLog(userId: string, action: string, details: string) {
  await (await db()).runAsync(
    'INSERT INTO activity_logs (client_id,user_id,action,details,created_at,synced) VALUES (?,?,?,?,?,0)',
    localId(), userId, action, details, new Date().toISOString()
  );
}
export async function saveRemoteLogs(rows: Omit<ActivityLog,'id'|'synced'>[]) {
  const d=await db();
  for(const row of rows) await d.runAsync(
    'INSERT OR IGNORE INTO activity_logs (client_id,user_id,action,details,created_at,synced) VALUES (?,?,?,?,?,1)',
    row.client_id,row.user_id,row.action,row.details,row.created_at
  );
}
export async function readLogs(userId: string, includeAll = false): Promise<ActivityLog[]> {
  return includeAll
    ? await (await db()).getAllAsync<ActivityLog>('SELECT * FROM activity_logs ORDER BY created_at DESC,id DESC')
    : await (await db()).getAllAsync<ActivityLog>('SELECT * FROM activity_logs WHERE user_id=? ORDER BY created_at DESC,id DESC', userId);
}
export async function getUnsyncedLogs(userId: string): Promise<ActivityLog[]> {
  return await (await db()).getAllAsync<ActivityLog>(
    'SELECT * FROM activity_logs WHERE user_id=? AND synced=0 ORDER BY id ASC', userId
  );
}
export async function markLogsSynced(ids: number[]) {
  const d = await db();
  for (const id of ids) await d.runAsync('UPDATE activity_logs SET synced=1 WHERE id=?', id);
}
export async function cacheCurrentAccount(account: LocalAccount) {
  await (await db()).runAsync('INSERT OR REPLACE INTO app_cache (key,value) VALUES (?,?)',
    'current_account', JSON.stringify(account));
}
export async function getCachedCurrentAccount(): Promise<LocalAccount | null> {
  const row = await (await db()).getFirstAsync<{value:string}>('SELECT value FROM app_cache WHERE key=?','current_account');
  return row ? JSON.parse(row.value) as LocalAccount : null;
}
export async function clearCachedCurrentAccount() {
  await (await db()).runAsync('DELETE FROM app_cache WHERE key=?','current_account');
}
export async function saveLocalAccounts(accounts: LocalAccount[]) {
  const d = await db();
  await d.withTransactionAsync(async () => {
    for (const a of accounts) await d.runAsync(`
      INSERT INTO local_accounts (id,name,email,username,account_type,pending) VALUES (?,?,?,?,?,0)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,
      username=excluded.username,account_type=excluded.account_type
      WHERE local_accounts.pending=0`,
      a.id,a.name,a.email,a.username,a.accountType);
    if (accounts.length) {
      const placeholders=accounts.map(()=>'?').join(',');
      await d.runAsync(`DELETE FROM local_accounts WHERE pending=0 AND id NOT IN (${placeholders})`,...accounts.map(a=>a.id));
    } else {
      await d.runAsync('DELETE FROM local_accounts WHERE pending=0');
    }
  });
}
export async function getLocalAccounts(): Promise<LocalAccount[]> {
  return await (await db()).getAllAsync<LocalAccount>(
    'SELECT id,name,email,username,account_type AS accountType,pending FROM local_accounts WHERE pending<>2 ORDER BY name COLLATE NOCASE'
  );
}
export async function queueCreate(account: LocalAccount, userId: string, operationId?: string) {
  const d = await db();
  await d.runAsync('INSERT INTO local_accounts (id,name,email,username,account_type,pending) VALUES (?,?,?,?,?,1)',
    account.id,account.name,account.email,account.username,account.accountType);
  await d.runAsync('INSERT INTO pending_operations (user_id,action,record_id,payload,created_at) VALUES (?,?,?,?,?)',
    userId,'create',account.id,JSON.stringify({...account,syncOperationId:operationId||localId()}),new Date().toISOString());
}
export async function queueUpdate(id: string, name: string, username: string, userId: string) {
  const d = await db();
  await d.runAsync('UPDATE local_accounts SET name=?,username=?,pending=1 WHERE id=?',name,username,id);
  const create = await d.getFirstAsync<{id:number;payload:string}>(
    "SELECT id,payload FROM pending_operations WHERE action='create' AND record_id=? AND user_id=?",id,userId);
  if (create) {
    const payload = JSON.parse(create.payload); payload.name=name; payload.username=username;
    await d.runAsync('UPDATE pending_operations SET payload=? WHERE id=?',JSON.stringify(payload),create.id);
  } else {
    const existing = await d.getFirstAsync<{id:number}>(
      "SELECT id FROM pending_operations WHERE action='update' AND record_id=? AND user_id=?",id,userId);
    if (existing) await d.runAsync('UPDATE pending_operations SET payload=?,last_error=NULL WHERE id=?',
      JSON.stringify({name,username}),existing.id);
    else await d.runAsync('INSERT INTO pending_operations (user_id,action,record_id,payload,created_at) VALUES (?,?,?,?,?)',
      userId,'update',id,JSON.stringify({name,username}),new Date().toISOString());
  }
}
export async function queueDelete(id: string, userId: string) {
  const d = await db();
  const create = await d.getFirstAsync<{id:number}>(
    "SELECT id FROM pending_operations WHERE action='create' AND record_id=? AND user_id=?",id,userId);
  if (create) {
    await d.runAsync('DELETE FROM pending_operations WHERE record_id=? AND user_id=?',id,userId);
    await d.runAsync('DELETE FROM local_accounts WHERE id=?',id);
  } else {
    await d.runAsync('UPDATE local_accounts SET pending=2 WHERE id=?',id);
    await d.runAsync('INSERT INTO pending_operations (user_id,action,record_id,payload,created_at) VALUES (?,?,?,?,?)',
      userId,'delete',id,'{}',new Date().toISOString());
  }
}
export async function getPendingOperations(userId: string): Promise<PendingOperation[]> {
  return await (await db()).getAllAsync<PendingOperation>('SELECT * FROM pending_operations WHERE user_id=? ORDER BY id ASC',userId);
}
export async function setOperationError(id: number, message: string) {
  await (await db()).runAsync('UPDATE pending_operations SET last_error=? WHERE id=?',message,id);
}
export async function finishOperation(id: number) {
  await (await db()).runAsync('DELETE FROM pending_operations WHERE id=?',id);
}
export async function finishCreate(tempId: string, serverId: string) {
  const d = await db();
  await d.runAsync('UPDATE local_accounts SET id=?,pending=0 WHERE id=?',serverId,tempId);
}
export async function finishDelete(id: string) {
  await (await db()).runAsync('DELETE FROM local_accounts WHERE id=?',id);
}
export async function markAccountSynced(id: string) {
  await (await db()).runAsync('UPDATE local_accounts SET pending=0 WHERE id=?',id);
}
export { localId };
