/************************************************************
 * DJ DIKKAT - Music Bot
 * Request bodies
 * JSON bodies for the internal HTTP server (internal/server.ts).
 * Only local callers reach it, but a bad or huge body still
 * gets a clear answer instead of an empty object or memory use.
 * Author: Yanoee
 ************************************************************/

type Body = Record<string, unknown>;

const MAX_BODY_BYTES = 1024 * 1024;

/** A request body the server refuses: answered with `status` and the code. */
export class BodyError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

/** The JSON body as an object ({} when empty or not an object). Bad JSON → 400, more than 1 MB → 413. */
export async function readBody(req: AsyncIterable<unknown> & { setEncoding(enc: BufferEncoding): unknown }): Promise<Body> {
  req.setEncoding('utf8');   // chunks as whole characters: a multi-byte letter split between chunks stays intact
  let raw = '';
  let bytes = 0;
  for await (const chunk of req) {
    const text = String(chunk);
    bytes += Buffer.byteLength(text);
    if (bytes > MAX_BODY_BYTES) throw new BodyError(413, 'body_too_large');
    raw += text;
  }
  if (!raw.trim()) return {};
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new BodyError(400, 'bad_json'); }
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Body : {};
}
