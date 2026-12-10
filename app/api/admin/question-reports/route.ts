import { NextRequest, NextResponse } from 'next/server';
import { getQuestionReports, resolveQuestionReport } from '@/lib/database';
import { verifyAdmin } from '@/app/api/admin/_lib/verify-admin';

export const dynamic = 'force-dynamic';

/**
 * GET  /api/admin/question-reports?status=open|resolved|all&limit=50
 * POST /api/admin/question-reports  { id }  — mark one report resolved
 */
export async function GET(request: NextRequest) {
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const requested = searchParams.get('status') || 'open';
    const status = requested === 'all' || requested === 'resolved' ? requested : 'open';
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50));

    const reports = await getQuestionReports(limit, status);
    return NextResponse.json({ reports });
  } catch (error) {
    console.error('Error fetching question reports:', error);
    return NextResponse.json({ error: 'Failed to fetch question reports' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const id = body?.id;
    if (typeof id !== 'string' || !id) {
      return NextResponse.json({ error: 'Report id is required' }, { status: 400 });
    }

    const resolved = await resolveQuestionReport(id);
    if (!resolved) {
      return NextResponse.json({ error: 'Report not found or already resolved' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error resolving question report:', error);
    return NextResponse.json({ error: 'Failed to resolve the report' }, { status: 500 });
  }
}
