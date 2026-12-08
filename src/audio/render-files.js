import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RENDERS_DIRECTORY = fileURLToPath(new URL('../../renders/', import.meta.url));

export function outputName(filename, extension) {
  if (filename === undefined) return `acid309-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`;
  if (typeof filename !== 'string' || filename.length > 120 || !/^[\p{L}\p{N}]/u.test(filename) || /[^\p{L}\p{N} _.\-]/u.test(filename)
    || /[ .]$/.test(filename) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(filename)) {
    throw Object.assign(new TypeError('filename에는 폴더 경로와 Windows 예약 이름을 사용할 수 없습니다.'), { statusCode: 400 });
  }
  return filename.toLowerCase().endsWith(`.${extension}`) ? filename : `${filename}.${extension}`;
}

export async function writeNewRender(path, bytes) {
  let file;
  try {
    file = await open(path, 'wx');
    await file.writeFile(bytes);
    await file.close();
  } catch (error) {
    if (file) {
      await file.close().catch(() => {});
      await unlink(path).catch(() => {});
    }
    if (error.code === 'EEXIST') throw Object.assign(new Error('같은 이름의 렌더가 이미 있습니다. 다른 filename을 사용하세요.'), { statusCode: 409 });
    throw error;
  }
  return path;
}

export async function saveRender(bytes, filename, directory = RENDERS_DIRECTORY) {
  await mkdir(directory, { recursive: true });
  return writeNewRender(resolve(directory, filename), bytes);
}
