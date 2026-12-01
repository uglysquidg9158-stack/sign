import * as SQLite from 'expo-sqlite';

export type LocalAccount = {
  id: string;
  name: string;
  email: string;
  username: string;
  accountType: 'user' | 'admin';
  pending?: boolean;
};
export type ActivityLog = {
  id: number;
  action: string;
  details: string;
  created_at: string;
  synced: number;
};
export type PendingOperation = {
  id: number;
  action: 'create' | 'update' | 'delete';
  record_id: string;
  payload: string;
  created_at: string;
  last_error: string | null;
};

let database: Promise<SQLite.SQLiteDatabase> | undefined;
async function db() {
  if (!database) database = (async () => {
    const value = await SQLite.openDatabaseAsync('sign-offline.db');
    await value.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS local_accounts (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
        username TEXT NOT NULL, account_type TEXT NOT NULL, pending INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL,
        details TEXT NOT NULL, created_at TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS pending_operations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL,
        record_id TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
        last_error TEXT
      );
    `);
    return value;
  })();
  return database;
}
export async function addLog(action: string, details: string, synced = false) {
  const d = await db();
  await d.runAsync('INSERT INTO activity_logs (action, details, created_at, synced) VALUES (?, ?, ?, ?)',
    action, details, new Date().toISOString(), synced ? 1 : 0);
}
export async function readLogs(): Promise<ActivityLog[]> {
  return (await (await db()).getAllAsync<ActivityLog>('SELECT * FROM activity_logs ORDER BY id DESC'));
}
export async function saveLocalAccounts(accounts: LocalAccount[]) {
  const d = await db();
  await d.withTransactionAsync(async () => {
    for (const a of accounts) {
      await d.runAsync(`INSERT INTO local_accounts (id,name,email,username,account_type,pending)
        VALUES (?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,
        username=excluded.username,account_type=excluded.account_type`,
      a.id,a.name,a.email,a.username,a.accountType);
    }
  });
}
export async function getLocalAccounts(): Promise<LocalAccount[]> {
  return await (await db()).getAllAsync<LocalAccount>(
    'SELECT id,name,email,username,account_type AS accountType,pending FROM local_accounts ORDER BY name COLLATE NOCASE'
  );
}
export async function queueCreate(account: LocalAccount) {
  const d = await db();
  await d.runAsync('INSERT INTO local_accounts (id,name,email,username,account_type,pending) VALUES (?,?,?,?,?,1)',
    account.id,account.name,account.email,account.username,account.accountType);
  await d.runAsync('INSERT INTO pending_operations (action,record_id,payload,created_at) VALUES (?,?,?,?)',
    'create',account.id,JSON.stringify(account),new Date().toISOString());
  await addLog('Account created',`${account.name} (${account.email}) created offline; awaiting sync.`);
}
export async function queueUpdate(id: string, name: string, username: string) {
  const d = await db();
  await d.runAsync('UPDATE local_accounts SET name=?,username=? WHERE id=?',name,username,id);
  const create = await d.getFirstAsync<{id:number;payload:string}>(
    "SELECT id,payload FROM pending_operations WHERE action='create' AND record_id=?",id);
  if (create) {
    const payload = JSON.parse(create.payload);
    payload.name = name; payload.username = username;
    await d.runAsync('UPDATE pending_operations SET payload=? WHERE id=?',JSON.stringify(payload),create.id);
  } else {
    const existing = await d.getFirstAsync<{id:number}>(
      "SELECT id FROM pending_operations WHERE action='update' AND record_id=?",id);
    if (existing) await d.runAsync('UPDATE pending_operations SET payload=?,last_error=NULL WHERE id=?',
      JSON.stringify({name,username}),existing.id);
    else await d.runAsync('INSERT INTO pending_operations (action,record_id,payload,created_at) VALUES (?,?,?,?)',
      'update',id,JSON.stringify({name,username}),new Date().toISOString());
  }
  await addLog('Account edited',`Updated ${name} (@${username}).`);
}
export async function queueDelete(id: string, label: string) {
  const d = await db();
  const create = await d.getFirstAsync<{id:number}>(
    "SELECT id FROM pending_operations WHERE action='create' AND record_id=?",id);
  if (create) {
    await d.runAsync('DELETE FROM pending_operations WHERE record_id=?',id);
    await d.runAsync('DELETE FROM local_accounts WHERE id=?',id);
  } else {
    await d.runAsync('DELETE FROM local_accounts WHERE id=?',id);
    await d.runAsync('INSERT INTO pending_operations (action,record_id,payload,created_at) VALUES (?,?,?,?)',
      'delete',id,'{}',new Date().toISOString());
  }
  await addLog('Account deleted',`${label} deleted locally; server deletion is pending.`);
}
export async function getPendingOperations(): Promise<PendingOperation[]> {
  return await (await db()).getAllAsync<PendingOperation>('SELECT * FROM pending_operations ORDER BY id ASC');
}
export async function setOperationError(id: number, message: string) {
  await (await db()).runAsync('UPDATE pending_operations SET last_error=? WHERE id=?',message,id);
}
export async function finishOperation(id: number) {
  await (await db()).runAsync('DELETE FROM pending_operations WHERE id=?',id);
}
export async function finishCreate(tempId: string, serverId: string, account: LocalAccount) {
  const d = await db();
  await d.runAsync('UPDATE local_accounts SET id=?,pending=0 WHERE id=?',serverId,tempId);
  await d.runAsync('UPDATE pending_operations SET record_id=? WHERE record_id=?',serverId,tempId);
  await d.runAsync("UPDATE pending_operations SET payload=? WHERE record_id=? AND action='update'",
    JSON.stringify({name:account.name,username:account.username}),serverId);
}
export async function markLogsSynced() {
  await (await db()).runAsync('UPDATE activity_logs SET synced=1');
}
