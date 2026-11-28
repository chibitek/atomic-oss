/** Read a fetch Response body into a Buffer while never holding more than
 * `maxBytes` of it: a longer body is cut off mid-flight and reported as null,
 * so one hostile or broken response cannot exhaust server memory. A declared
 * content-length over the cap skips the read entirely. */
export async function readBodyCapped(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) {
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > maxBytes ? null : bytes;
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  // returning out of for await cancels the stream, so nothing past the cap
  // is pulled off the socket, let alone buffered
  for await (const chunk of res.body) {
    received += chunk.byteLength;
    if (received > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
