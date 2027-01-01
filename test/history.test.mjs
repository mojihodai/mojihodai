import test from "node:test";
import assert from "node:assert/strict";
import { createHistory } from "../public/lib/history.js";

// この層が使う操作のみ。中断時は作業用の Map を破棄して、確定前の状態を保つ。
function fakeIdb() {
  const data = new Map(), reads = [];
  let full = false;
  function transaction(keys, mode) {
    const draft = structuredClone(data), requests = [];
    let aborted = false;
    const tx = {
      abort() { aborted = true; },
      objectStore(key) {
        assert.ok(keys.includes(key));
        const map = draft.get(key);
        return {
          put: row => map.set(row.id, structuredClone(row)),
          get: id => ({ result: map.get(id) }),
          getAll() {
            reads.push(key);
            const req = { result: [...map.values()] };
            requests.push(req);
            return req;
          },
          delete: id => map.delete(id),
          clear: () => map.clear()
        };
      }
    };
    queueMicrotask(() => {
      if (aborted) return tx.onabort();
      for (const req of requests) req.onsuccess?.();
      if (full && mode === "readwrite") {
        tx.error = new DOMException("容量不足", "QuotaExceededError");
        return tx.onabort();
      }
      for (const key of keys) data.set(key, draft.get(key));
      tx.oncomplete();
    });
    return tx;
  }

  return {
    reads,
    fill() { full = true; },
    open() {
      const req = { result: { transaction, createObjectStore: key => data.set(key, new Map()), close() {} } };
      queueMicrotask(() => {
        if (!data.size) req.onupgradeneeded();
        req.onsuccess();
      });
      return req;
    }
  };
}

const record = (id, updated) => ({
  id, title: "会議", duration: 12, created: 1, updated,
  ss: [{ text: "はい。", speaker: 0 }, { text: "次。", speaker: 2 }], names: ["甲", "乙", "丙"], peaks: new Float32Array([0.5])
});

test("履歴一覧は本文を読まず、保存対象に音声を含めない", async () => {
  const idb = fakeIdb(), h = createHistory({ idb });
  const r = record("a", 2);
  await h.put({ ...r, audio: new ArrayBuffer(30) });
  idb.reads.length = 0;
  assert.deepEqual(await h.list(), [{ id: "a", title: "会議", duration: 12, created: 1, updated: 2, chars: 5, speakers: 2 }]);
  assert.deepEqual(idb.reads, ["summary"]);
  assert.deepEqual(await h.get("a"), r);
});

test("更新日時順に並び、個別削除と全消去ができる", async () => {
  const h = createHistory({ idb: fakeIdb() });
  for (const r of [record("a", 1), record("b", 2), record("a", 4), record("c", 3)]) await h.put(r);
  assert.deepEqual((await h.list()).map(x => x.id), ["a", "c", "b"]);
  await h.remove("a");
  assert.equal(await h.get("a"), undefined);
  assert.equal((await h.list()).length, 2);
  await h.clear();
  assert.deepEqual(await h.list(), []);
  assert.equal(await h.get("c"), undefined);
});

test("複製エラー時に一覧だけが更新されず、利用拒否も呼び出し側で処理できる", async () => {
  const h = createHistory({ idb: fakeIdb() });
  await h.put(record("a", 1));
  await assert.rejects(h.put({ ...record("a", 2), peaks: () => {} }), { name: "DataCloneError" });
  assert.equal((await h.list())[0].updated, 1);
  assert.deepEqual(await h.get("a"), record("a", 1));
  await assert.rejects(createHistory({ idb: null }).list());
  await assert.rejects(createHistory({ idb: { open() { throw new Error("利用拒否"); } } }).list(), /利用拒否/);
});

test("容量不足で確定できなかった場合に古い履歴を失わない", async () => {
  const idb = fakeIdb(), h = createHistory({ idb, max: 1 });
  await h.put(record("a", 1));
  idb.fill();
  await assert.rejects(h.put(record("b", 2)), { name: "QuotaExceededError" });
  assert.deepEqual((await h.list()).map(x => x.id), ["a"]);
  assert.deepEqual(await h.get("a"), record("a", 1));
  assert.equal(await h.get("b"), undefined);
});

test("途中の位置だけ一覧に出し、同じ履歴を完成版で置き換える。旧形式にも戻せる", async () => {
  const h = createHistory({ idb: fakeIdb() }), old = record("old", 1), r = record("a", 2);
  const resume = { offset: 160000, last: 9.72, level: -24.7, id: 2, key: "照合", diar: true };
  await h.put(old);
  await h.put({ ...r, max: 3, resume });
  assert.deepEqual(await h.get("old"), old);
  assert.deepEqual(await h.get("a"), { ...r, max: 3, resume });
  const [row] = await h.list();
  assert.equal(row.offset, resume.offset);
  assert.ok(!("resume" in row));
  const done = { ...r, audioKey: resume.key };
  await h.put(done);
  assert.deepEqual(await h.get("a"), done);
  assert.ok(!("audioKey" in (await h.list())[0]));
  assert.deepEqual((await h.list()).map(x => [x.id, "offset" in x]), [["a", false], ["old", false]]);
});

test("飛ばした区間は途中と完了の本文に残し、一覧と飛ばさなかった記録には入れない", async () => {
  const h = createHistory({ idb: fakeIdb() }), r = record("a", 2), skipped = [[10.78, 20.08]];
  await h.put({ ...r, resume: { offset: 480000, skipped } });
  assert.deepEqual((await h.get("a")).resume.skipped, skipped);
  await h.put({ ...r, skipped });
  assert.deepEqual(await h.get("a"), { ...r, skipped });
  assert.ok(!("skipped" in (await h.list())[0]));
  await h.put({ ...r, skipped: [] });
  assert.deepEqual(await h.get("a"), r);
});
