const stores = ["summary", "records"];
const newest = (a, b) => a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0;

function open(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.open("mojiokoshin-history", 1); // 前の名前のまま。変えると、保存してある文字起こしが見えなくなる
    let blocked = false;
    req.onupgradeneeded = () => {
      for (const key of stores) req.result.createObjectStore(key, { keyPath: "id" });
    };
    req.onblocked = () => {
      blocked = true;
      reject(new Error("別のタブで履歴を使用中です"));
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

export function createHistory({ idb } = {}) {
  async function run(keys, mode, action) {
    const db = await open(idb === undefined ? globalThis.indexedDB : idb);
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(keys, mode);
        tx.onabort = () => reject(tx.error || new Error("履歴の処理が中断されました"));
        try {
          const req = action(...keys.map(key => tx.objectStore(key)));
          tx.oncomplete = () => resolve(req?.result);
        } catch (error) {
          // 直前の書き込みも、複製できない値などによる同期例外と一緒に取り消す。
          tx.abort();
          reject(error);
        }
      });
    } finally {
      db.close();
    }
  }

  async function put({ id, title, duration, created, updated, ss, names, peaks, max, resume, skipped, audioKey }) {
    return run(stores, "readwrite", (summary, records) => {
      const chars = ss.reduce((n, s) => n + s.text.length, 0);
      const speakers = new Set(ss.map(s => s.speaker).filter(k => k >= 0)).size;
      summary.put({ id, title, duration, created, updated, chars, speakers, ...(resume ? { offset: resume.offset } : {}) });
      records.put({ id, title, duration, created, updated, ss, names, peaks, ...(max ? { max } : {}), ...(resume ? { resume } : {}), ...(skipped?.length ? { skipped } : {}), ...(audioKey ? { audioKey } : {}) });
    });
  }

  return {
    list: async () => (await run(["summary"], "readonly", s => s.getAll())).sort(newest),
    get: id => run(["records"], "readonly", s => s.get(id)),
    put,
    remove: id => run(stores, "readwrite", (summary, records) => { summary.delete(id); records.delete(id); }),
    clear: () => run(stores, "readwrite", (summary, records) => { summary.clear(); records.clear(); })
  };
}
