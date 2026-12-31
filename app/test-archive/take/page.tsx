import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { TakeOnline } from '@/components/test-archive/take-online';
import { tournamentTitle } from '@/lib/drive-archive';
import { getDriveExam } from '@/lib/drive-archive-data';
import { divisionLabel } from '@/lib/test-archive';

export const metadata: Metadata = {
  title: 'Take a Past Tournament Test Online',
  robots: { index: false },
};

export default function TakeOnlinePage({ searchParams }: { searchParams: { file?: string | string[] } }) {
  const exam = typeof searchParams.file === 'string' ? getDriveExam(searchParams.file) : null;
  if (!exam) notFound();

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-12">
        <Link href="/test-archive" className="text-sm text-blue-700 underline hover:text-blue-900">
          Back to the Test Archive
        </Link>
        <h1 className="mt-4 text-3xl font-bold text-gray-900">{exam.event}</h1>
        <p className="mt-1 text-lg text-gray-600">
          {[[exam.year, tournamentTitle(exam.tournament)].filter(Boolean).join(' '), divisionLabel(exam.division)]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <TakeOnline file={exam.test.id} testName={exam.test.name} keyName={exam.key.name} testUrl={exam.url} />
      </div>
    </div>
  );
}
