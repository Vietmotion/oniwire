const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { hash, createStore } = require("../scripts/package-cache");

function fakeDirectory(){
  const files = new Map();
  let timestamp = 0;
  const missing = () => Object.assign(new Error("Missing file"), { name: "NotFoundError" });
  return {
    files,
    async getFileHandle(name, options = {}){
      if(!files.has(name) && !options.create) throw missing();
      if(!files.has(name)) files.set(name, { blob: new Blob([]), modified: ++timestamp });
      return {
        kind: "file",
        async getFile(){
          const entry = files.get(name);
          if(!entry) throw missing();
          const file = entry.blob;
          Object.defineProperty(file, "lastModified", { value: entry.modified, configurable: true });
          return file;
        },
        async createWritable(){
          let blob;
          return {
            async write(value){ blob = value; },
            async close(){ files.set(name, { blob, modified: ++timestamp }); },
            async abort(){}
          };
        }
      };
    },
    async *entries(){
      for(const name of files.keys()) yield [name, await this.getFileHandle(name)];
    },
    async removeEntry(name){
      if(!files.delete(name)) throw missing();
    }
  };
}

test("stores, retrieves and removes content by SHA-256 key", async () => {
  const dir = fakeDirectory();
  const cache = createStore(dir, 100);
  const key = await hash("example", webcrypto);
  assert.equal(await cache.get(key), null);
  await cache.put(key, new Blob(["hello"]));
  assert.equal(await (await cache.get(key)).text(), "hello");
  await cache.remove(key);
  assert.equal(await cache.get(key), null);
  await assert.rejects(cache.get("../other"), /Invalid/);
});

test("refuses a full folder without deleting or overwriting existing files", async () => {
  const dir = fakeDirectory();
  const cache = createStore(dir, 5);
  const first = await hash("first", webcrypto);
  const second = await hash("second", webcrypto);
  dir.files.set("important.txt", { blob: new Blob(["keep"]), modified: 0 });
  await cache.put(first, new Blob(["123"]));
  await assert.rejects(cache.put(second, new Blob(["456"])), /folder is full/);
  assert.equal(await (await cache.get(first)).text(), "123");
  await cache.put(first, new Blob(["new"]));
  assert.equal(await (await cache.get(first)).text(), "123");
  assert.equal(await cache.get(second), null);
  assert.equal(dir.files.has("important.txt"), true);
  await assert.rejects(cache.put(first, new Blob(["123456"])), /storage limit/);
});

test("clear removes only Oniwire cache files and reports the count", async () => {
  const dir = fakeDirectory();
  const cache = createStore(dir, 100);
  const first = await hash("first", webcrypto);
  const second = await hash("second", webcrypto);
  await cache.put(first, new Blob(["123"]));
  await cache.put(second, new Blob(["456"]));
  dir.files.set("important.txt", { blob: new Blob(["keep"]), modified: 0 });
  dir.files.set(`oniwire-package-v1-${"z".repeat(64)}.bin`, { blob: new Blob(["not a cache key"]), modified: 0 });
  assert.equal(await cache.clear(), 2);
  assert.equal(await cache.get(first), null);
  assert.equal(await cache.get(second), null);
  assert.equal(dir.files.has("important.txt"), true);
  assert.equal(dir.files.has(`oniwire-package-v1-${"z".repeat(64)}.bin`), true);
  assert.equal(await cache.clear(), 0);
});

test("storage errors are surfaced and do not poison subsequent operations", async () => {
  const dir = fakeDirectory();
  const original = dir.getFileHandle;
  let fail = true;
  dir.getFileHandle = async function(name, options){
    if(options?.create && fail){
      fail = false;
      throw new Error("Permission denied");
    }
    return original.call(this, name, options);
  };
  const cache = createStore(dir, 100);
  const key = await hash("retry", webcrypto);
  await assert.rejects(cache.put(key, new Blob(["data"])), /Permission denied/);
  await cache.put(key, new Blob(["data"]));
  assert.equal(await (await cache.get(key)).text(), "data");
});

test("revoked folder permission is surfaced without modifying existing data", async () => {
  const dir = fakeDirectory();
  const cache = createStore(dir, 100);
  const key = await hash("permission", webcrypto);
  await cache.put(key, new Blob(["owned"]));
  const original = dir.getFileHandle;
  dir.getFileHandle = async () => { throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }); };
  await assert.rejects(cache.get(key), /Permission denied/);
  await assert.rejects(cache.put(key, new Blob(["replacement"])), /Permission denied/);
  dir.getFileHandle = original;
  assert.equal(await (await cache.get(key)).text(), "owned");
});
