/** Downloads listed Drive files as PDFs. Nothing is written to disk or database. */
import type { ArchiveFile } from './drive-exam-pairs';
import { safeFetch } from './url-guard';

const MAX_BYTES = 50 * 1024 * 1024;
const KEEP = 4;

/** The file cannot be read as it is; trying again would not help. */
export class DriveFileError extends Error {}

function downloadUrl({ id, kind }: ArchiveFile): string {
  if (kind === 'doc') return `https://docs.google.com/document/d/${id}/export?format=pdf`;
  if (kind === 'slides') return `https://docs.google.com/presentation/d/${id}/export/pdf`;
  // confirm=t skips the page that says a large file was not virus scanned
  return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
}

async function download(file: ArchiveFile): Promise<Uint8Array> {
  const { response, body } = await safeFetch(downloadUrl(file), MAX_BYTES, undefined, 5);
  if (response.status === 429 || response.status >= 500) {
    throw new Error(`Google Drive returned HTTP ${response.status}`);
  }
  // Drive answers with a web page when a file was removed or is not shared
  if (!response.ok || !new TextDecoder('latin1').decode(body.slice(0, 1024)).includes('%PDF')) {
    throw new DriveFileError('Google Drive did not return a PDF for this file. The tournament may have moved it.');
  }
  return body;
}

// Paging through one test asks for the same file again and again
const recent = new Map<string, Promise<Uint8Array>>();

export function getDrivePdf(file: ArchiveFile): Promise<Uint8Array> {
  const found = recent.get(file.id);
  const pdf = found ?? download(file);
  recent.delete(file.id);
  recent.set(file.id, pdf);
  if (!found) pdf.catch(() => recent.delete(file.id));
  if (recent.size > KEEP) recent.delete(recent.keys().next().value as string);
  return pdf;
}
