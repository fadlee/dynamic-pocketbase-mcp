import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from './errors.js';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

export interface FileUpload {
  field: string;
  path?: string;
  content?: string;
  base64?: string;
  filename?: string;
  type?: string;
}

// Reading local files is opt-in and limited to one directory, so that the model
// cannot be talked into uploading arbitrary files such as keys or .env files.
async function readAllowedFile(filePath: string, filesDir: string | undefined): Promise<Buffer> {
  if (!filesDir) {
    throw new ValidationError('Uploading from a path requires the POCKETBASE_FILES_DIR environment variable');
  }

  let root: string;
  let target: string;
  try {
    root = await realpath(filesDir);
    target = await realpath(path.resolve(root, filePath));
  } catch {
    throw new ValidationError(`File not found: ${filePath}`);
  }

  // Both paths are resolved, so symlinks cannot lead outside the directory.
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ValidationError(`File is outside POCKETBASE_FILES_DIR: ${filePath}`);
  }

  const info = await stat(target);
  if (!info.isFile()) {
    throw new ValidationError(`Not a file: ${filePath}`);
  }
  if (info.size > MAX_FILE_BYTES) {
    throw new ValidationError(`File is larger than ${MAX_FILE_BYTES} bytes: ${filePath}`);
  }

  return readFile(target);
}

// Builds the multipart body PocketBase expects: the record data as @jsonPayload plus one part per file.
export async function buildRecordForm(
  data: Record<string, unknown>,
  files: FileUpload[],
  filesDir: string | undefined
): Promise<FormData> {
  const form = new FormData();
  form.append('@jsonPayload', JSON.stringify(data));

  for (const file of files) {
    const bytes =
      file.path !== undefined
        ? await readAllowedFile(file.path, filesDir)
        : Buffer.from(file.base64 ?? file.content ?? '', file.base64 !== undefined ? 'base64' : 'utf8');
    const filename = file.filename ?? path.basename(file.path!);
    form.append(file.field, new Blob([new Uint8Array(bytes)], { type: file.type ?? '' }), filename);
  }

  return form;
}
