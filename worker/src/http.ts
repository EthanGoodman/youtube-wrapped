/** Reading request bodies safely. */
export class TooLarge extends Error {}

/** Read a gzip body, refusing it as soon as it unpacks past `maxBytes` (so a tiny "zip bomb" can't fill memory). */
export async function gunzipCapped(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = body.pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new TooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
