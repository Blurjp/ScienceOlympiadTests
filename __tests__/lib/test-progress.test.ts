/**
 * @jest-environment jsdom
 */
import { clearUnfinishedTest, loadUnfinishedTest, saveTestProgress, saveUnfinishedTest } from '@/lib/test-progress';
import type { Test } from '@/lib/types';

const exam = {
  id: 't1',
  title: 'Optics',
  totalTime: 600,
  questions: [{ id: 'q1' }, { id: 'q2' }],
} as unknown as Test;
const progress = {
  answers: [{ questionId: 'q1', answer: 'A' }],
  questionIndex: 1,
  timeRemaining: 420,
  isTimerRunning: true,
};

describe('an unfinished test', () => {
  beforeEach(() => sessionStorage.clear());

  test('comes back with its answers, question and clock', () => {
    saveUnfinishedTest(exam);
    saveTestProgress('t1', progress);
    expect(loadUnfinishedTest()).toEqual({ test: exam, progress });
  });

  test('is gone once cleared, and progress on another test is not mixed in', () => {
    saveUnfinishedTest(exam);
    saveTestProgress('other', progress);
    expect(loadUnfinishedTest()).toBeNull();
    saveTestProgress('t1', progress);
    clearUnfinishedTest();
    expect(loadUnfinishedTest()).toBeNull();
  });

  test('damaged or finished data is ignored, and a bad position is brought in range', () => {
    sessionStorage.setItem('soa:unfinished-test', '{');
    expect(loadUnfinishedTest()).toBeNull();
    saveUnfinishedTest(exam);
    saveTestProgress('t1', { ...progress, timeRemaining: 0 });
    expect(loadUnfinishedTest()).toBeNull();
    saveTestProgress('t1', { ...progress, questionIndex: 9, timeRemaining: 9999 });
    expect(loadUnfinishedTest()?.progress).toMatchObject({ questionIndex: 1, timeRemaining: 600 });
  });
});
