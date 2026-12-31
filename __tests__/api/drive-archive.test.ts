/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/drive-archive/route';
import type { DriveEventFiles, DriveTournamentSummary } from '@/lib/drive-archive';

const get = async (query = '') => {
  const response = await GET(new NextRequest(`http://localhost/api/drive-archive${query}`));
  return { status: response.status, body: await response.json() };
};

describe('GET /api/drive-archive', () => {
  test('lists tournaments newest first, each with a unique id and a link', async () => {
    const { body } = await get();
    const rows = body.tournaments as DriveTournamentSummary[];
    expect(rows.length).toBeGreaterThan(200);
    expect(new Set(rows.map((t) => t.id)).size).toBe(rows.length);
    expect(rows.every((t) => t.url.startsWith('https://') || t.url.startsWith('http://'))).toBe(true);
    const years = rows.map((t) => t.year ?? 0);
    expect(years).toEqual([...years].sort((a, b) => b - a));
  });

  test("a tournament's files are grouped by event and link to Google", async () => {
    const { body } = await get('?tournament=2026-archimedean-invitational-b');
    const circuit = (body.events as DriveEventFiles[]).find((e) => e.event === 'Circuit Lab');
    expect(circuit?.files.map((f) => f.type)).toEqual(['test', 'key']);
    expect(circuit?.files.every((f) => /^https:\/\/(drive|docs)\.google\.com\//.test(f.url))).toBe(true);
  });

  test('an event is read across tournaments, within a division', async () => {
    const { body } = await get('?event=Circuit%20Lab&division=C');
    const groups = Object.values(body.tournaments as Record<string, DriveEventFiles[]>).flat();
    expect(groups.length).toBeGreaterThan(10);
    expect(groups.every((g) => g.event === 'Circuit Lab' && g.division !== 'B')).toBe(true);
  });

  test('an unknown tournament is a 404', async () => {
    expect((await get('?tournament=nope')).status).toBe(404);
  });
});
