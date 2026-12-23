// 按字节位置读记录文件。文件可能有几百 MB，只流式扫描，之后按位置取用到的行。
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createZstdDecompress } from "node:zlib";

export interface Span { offset: number; length: number }

/** Codex 会把旧会话压缩成 .zst，位置按解压后计算。 */
const compressed = (path: string) => path.endsWith(".zst");

function chunks(path: string, start: number): AsyncIterable<Buffer> {
  if (!compressed(path)) return createReadStream(path, { start, highWaterMark: 1 << 20 });
  const source = createReadStream(path);
  const output = createZstdDecompress();
  source.on("error", error => output.destroy(error));
  output.on("close", () => source.destroy());
  return source.pipe(output);
}

/** 逐行交出内容，返回最后一个完整行之后的位置。正在写入的半行留到下次。 */
export async function scan(path: string, start: number, accept: (line: Buffer, span: Span) => void) {
  let offset = start;
  let rest: Buffer[] = [];
  let restLength = 0;
  for await (const chunk of chunks(path, start)) {
    let from = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
      const piece = chunk.subarray(from, end);
      const line = rest.length ? Buffer.concat([...rest, piece]) : piece;
      if (line.length) accept(line, { offset, length: line.length });
      offset += line.length + 1;
      rest = [];
      restLength = 0;
      from = end + 1;
    }
    if (from < chunk.length) {
      rest.push(chunk.subarray(from));
      restLength += chunk.length - from;
    }
  }
  // 压缩后的文件不会再写入，末尾没有换行也是完整的一行。
  if (restLength && compressed(path)) {
    accept(Buffer.concat(rest), { offset, length: restLength });
    offset += restLength;
  }
  return offset;
}

/** 按位置从小到大取出若干段。 */
export async function* read(path: string, spans: Span[]): AsyncGenerator<Buffer> {
  if (!compressed(path)) {
    const file = await open(path, "r");
    try {
      for (const { offset, length } of spans) {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        if (bytesRead !== length) throw new Error("Record file changed");
        yield buffer;
      }
    } finally {
      await file.close();
    }
    return;
  }
  let at = 0;
  let next = 0;
  let parts: Buffer[] = [];
  for await (const chunk of chunks(path, 0)) {
    while (next < spans.length) {
      const { offset, length } = spans[next]!;
      const piece = chunk.subarray(Math.max(0, offset - at), Math.max(0, offset + length - at));
      if (piece.length) parts.push(piece);
      if (offset + length > at + chunk.length) break;
      yield Buffer.concat(parts);
      parts = [];
      next++;
    }
    if (next === spans.length) return;
    at += chunk.length;
  }
  throw new Error("Record file changed");
}
