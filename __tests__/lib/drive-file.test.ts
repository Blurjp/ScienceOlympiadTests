import { DriveFileError, getDrivePdf } from '@/lib/drive-file';
import { safeFetch } from '@/lib/url-guard';

jest.mock('@/lib/url-guard', () => ({ safeFetch: jest.fn() }));
const fetchMock = safeFetch as jest.Mock;
const file = (id: string, kind: 'pdf' | 'doc' | 'slides' = 'pdf') => ({ id, kind, name: id, type: 'test' as const });
const answer = (body: string, status = 200) => ({
  response: { ok: status < 400, status },
  body: new TextEncoder().encode(body),
});

beforeEach(() => fetchMock.mockReset().mockResolvedValue(answer('%PDF-1.7')));

test('asks Google for a PDF, whatever the file is, and once per file', async () => {
  await getDrivePdf(file('a'));
  await getDrivePdf(file('a'));
  await getDrivePdf(file('b', 'doc'));
  await getDrivePdf(file('c', 'slides'));
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    'https://drive.usercontent.google.com/download?id=a&export=download&confirm=t',
    'https://docs.google.com/document/d/b/export?format=pdf',
    'https://docs.google.com/presentation/d/c/export/pdf',
  ]);
});

test('a removed file is final; a busy Google is not, and can be tried again', async () => {
  fetchMock.mockResolvedValueOnce(answer('<html>Not found</html>'));
  await expect(getDrivePdf(file('gone'))).rejects.toBeInstanceOf(DriveFileError);
  fetchMock.mockResolvedValueOnce(answer('busy', 503));
  await expect(getDrivePdf(file('busy'))).rejects.not.toBeInstanceOf(DriveFileError);
  await expect(getDrivePdf(file('busy'))).resolves.toBeInstanceOf(Uint8Array);
});

test('only a few files are kept in memory', async () => {
  for (const id of ['1', '2', '3', '4', '5', '1']) await getDrivePdf(file(id));
  expect(fetchMock).toHaveBeenCalledTimes(6);
});
