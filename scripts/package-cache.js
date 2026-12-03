(function(root, factory){
  if(typeof module === "object" && module.exports) module.exports = factory();
  else root.oniwirePackageCache = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  const PREFIX = "oniwire-package-v1-";
  const KEY = /^[a-f0-9]{64}$/;

  function fileName(key){
    if(!KEY.test(key)) throw new Error("Invalid Package cache key.");
    return `${PREFIX}${key}.bin`;
  }

  async function hash(bytes, cryptoApi = globalThis.crypto){
    if(!cryptoApi?.subtle) throw new Error("Secure hashing is unavailable.");
    const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
    const digest = new Uint8Array(await cryptoApi.subtle.digest("SHA-256", data));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function createStore(directory, maxBytes = 512 * 1024 * 1024){
    if(!directory || typeof directory.getFileHandle !== "function" ||
       typeof directory.removeEntry !== "function" || typeof directory.entries !== "function"){
      throw new Error("Package cache directory is unavailable.");
    }
    if(!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("Invalid Package cache limit.");
    let pending = Promise.resolve();
    function exclusive(fn){
      const current = pending.then(fn);
      pending = current.then(() => undefined, () => undefined);
      return current;
    }
    async function get(key){
      const name = fileName(key);
      let handle;
      try{
        handle = await directory.getFileHandle(name);
      }catch(error){
        if(error?.name === "NotFoundError") return null;
        throw error;
      }
      return await handle.getFile();
    }
    async function put(key, blob){
      const name = fileName(key);
      if(!(blob instanceof Blob)) throw new Error("Package cache data must be a Blob.");
      if(blob.size > maxBytes) throw new Error("Package cache exceeds the storage limit.");
      return exclusive(async () => {
        try{
          await directory.getFileHandle(name);
          return;
        }catch(error){
          if(error?.name !== "NotFoundError") throw error;
        }
        let total = 0;
        for await(const [entryName, handle] of directory.entries()){
          if(handle.kind !== "file" || !entryName.startsWith(PREFIX) ||
             !KEY.test(entryName.slice(PREFIX.length, -4)) || !entryName.endsWith(".bin") ||
             entryName === name) continue;
          const file = await handle.getFile();
          total += file.size;
        }
        if(total + blob.size > maxBytes) throw new Error("Package cache folder is full; remove cache files manually.");
        const handle = await directory.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        try{
          await writable.write(blob);
          await writable.close();
        }catch(error){
          await writable.abort();
          throw error;
        }
      });
    }
    async function remove(key){
      const name = fileName(key);
      return exclusive(async () => {
        try{
          await directory.removeEntry(name);
        }catch(error){
          if(error?.name !== "NotFoundError") throw error;
        }
      });
    }
    async function clear(){
      return exclusive(async () => {
        const names = [];
        for await(const [entryName, handle] of directory.entries()){
          if(handle.kind !== "file" || !entryName.startsWith(PREFIX) || !entryName.endsWith(".bin") ||
             !KEY.test(entryName.slice(PREFIX.length, -4))) continue;
          names.push(entryName);
        }
        let removed = 0;
        for(const name of names){
          try{
            await directory.removeEntry(name);
            removed++;
          }catch(error){
            if(error?.name !== "NotFoundError") throw error;
          }
        }
        return removed;
      });
    }
    return { get, put, remove, clear };
  }

  function createBrowserStore(indexedDb = globalThis.indexedDB){
    if(!indexedDb) throw new Error("Browser Package cache is unavailable.");
    const dbPromise = new Promise((resolve, reject) => {
      const request = indexedDb.open("oniwire-package-cache", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("entries");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Cannot open Package cache."));
      request.onblocked = () => reject(new Error("Package cache is blocked."));
    });
    async function transaction(mode, action){
      const db = await dbPromise;
      return new Promise((resolve, reject) => {
        const tx = db.transaction("entries", mode);
        const request = action(tx.objectStore("entries"));
        let value;
        request.onsuccess = () => { value = request.result; };
        tx.oncomplete = () => resolve(value ?? null);
        tx.onerror = () => reject(tx.error || new Error("Package cache transaction failed."));
        tx.onabort = () => reject(tx.error || new Error("Package cache transaction aborted."));
      });
    }
    return {
      get: key => { fileName(key); return transaction("readonly", store => store.get(key)); },
      put: (key, blob) => {
        fileName(key);
        if(!(blob instanceof Blob)) throw new Error("Package cache data must be a Blob.");
        return transaction("readwrite", store => store.put(blob, key));
      },
      remove: key => { fileName(key); return transaction("readwrite", store => store.delete(key)); }
    };
  }

  return { hash, createStore, createBrowserStore };
});
