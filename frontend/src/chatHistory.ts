import { pageRange } from './journalPager';

export type ChatMessage = {
  role: 'user' | 'model';
  text: string;
  snapshotUrl?: string | null;
  thoughts?: string;
  notice?: string;
  isError?: boolean;
  chips?: {ok:boolean; label:string}[];
};

export type ChatPreview = {
  id: string;
  scope: string;
  title: string;
  preview: string;
  updated: number;
  count: number;
  sessionId: string | null;
};

let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request = indexedDB.open('rawcharting.chats',1);
    request.onupgradeneeded = ()=>{
      const db = request.result;
      db.createObjectStore('chats',{keyPath:'id'}).createIndex('recent',['scope','updated']);
      db.createObjectStore('messages');
    };
    request.onsuccess = ()=>resolve(request.result);
    request.onerror = ()=>reject(request.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve,reject)=>{
    request.onsuccess = ()=>resolve(request.result);
    request.onerror = ()=>reject(request.error);
  });
}
function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve,reject)=>{
    tx.oncomplete = ()=>resolve();
    tx.onabort = ()=>reject(tx.error);
  });
}
const thread = (id:string)=>IDBKeyRange.bound([id,0],[id,Infinity]);

export async function saveMessage(chat:ChatPreview, message:ChatMessage) {
  const db = await openDatabase();
  const tx = db.transaction(['chats','messages'],'readwrite');
  const chats = tx.objectStore('chats');
  // Avoid resurrecting a deleted conversation or overwriting another tab's replies.
  const previous = chats.get(chat.id);
  previous.onsuccess = ()=>{
    if ((previous.result?.count ?? 0) !== chat.count-1) return tx.abort();
    chats.put(chat);
    tx.objectStore('messages').add(message,[chat.id,chat.count]);
  };
  return committed(tx);
}

export async function listChats(scope:string, requested:number) {
  const db=await openDatabase();
  const index=db.transaction('chats').objectStore('chats').index('recent');
  const range=IDBKeyRange.bound([scope,0],[scope,Infinity]);
  const count=await result(index.count(range));
  const {page,pages,start,end}=pageRange(count,requested,10);
  const rows:ChatPreview[]=[];
  if(count) await new Promise<void>((resolve,reject)=>{
    const request=index.openCursor(range,'prev');
    let skip=start;
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor) return resolve();
      if(skip) { cursor.advance(skip); skip=0; return; }
      rows.push(cursor.value);
      if(rows.length===end-start) resolve();
      else cursor.continue();
    };
  });
  return {page,pages,rows};
}

export async function readChat(id:string) {
  const db=await openDatabase();
  const tx=db.transaction(['chats','messages']);
  const [chat,messages]=await Promise.all([
    result<ChatPreview | undefined>(tx.objectStore('chats').get(id)),
    result<ChatMessage[]>(tx.objectStore('messages').getAll(thread(id))),
  ]);
  if(!chat) throw Error('Chat no longer available');
  return {chat,messages};
}

export async function deleteChat(id:string) {
  const db=await openDatabase();
  const tx=db.transaction(['chats','messages'],'readwrite');
  tx.objectStore('messages').delete(thread(id));
  tx.objectStore('chats').delete(id);
  return committed(tx);
}
