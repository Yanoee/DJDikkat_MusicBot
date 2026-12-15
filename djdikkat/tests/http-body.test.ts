// Internal API request bodies — `npm test`. A fake request (no server): bad JSON is
// a 400, more than 1 MB a 413, an empty body an empty object.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BodyError, readBody } from '../src/lib/http-body.ts';

function req(...chunks: string[]) {
  const seen: string[] = [];
  return {
    seen,
    setEncoding(enc: string) { seen.push(enc); },
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; }
  };
}

const status = (code: number) => (err: unknown) => err instanceof BodyError && err.status === code;

test('JSON objects come through, read as utf8', async () => {
  const r = req('{"title":"Şarkı', ' çalıyor","n":1}');
  assert.deepEqual(await readBody(r), { title: 'Şarkı çalıyor', n: 1 });
  assert.deepEqual(r.seen, ['utf8']);
});

test('an empty body or a non-object is an empty object', async () => {
  assert.deepEqual(await readBody(req()), {});
  assert.deepEqual(await readBody(req('  \n')), {});
  assert.deepEqual(await readBody(req('[1,2]')), {});
  assert.deepEqual(await readBody(req('null')), {});
});

test('bad JSON is a 400, more than 1 MB a 413', async () => {
  await assert.rejects(readBody(req('{"a":')), status(400));
  await assert.rejects(readBody(req('x'.repeat(600_000), 'x'.repeat(600_000))), status(413));
  // 1 MB counts bytes, not characters: 400k two-byte letters are 800 KB, fine; 600k are too many.
  assert.deepEqual(await readBody(req(`{"t":"${'ş'.repeat(400_000)}"}`)), { t: 'ş'.repeat(400_000) });
  await assert.rejects(readBody(req(`{"t":"${'ş'.repeat(600_000)}"}`)), status(413));
});
