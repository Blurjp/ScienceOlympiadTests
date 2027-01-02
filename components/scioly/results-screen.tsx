'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Test, UserAnswer, TestResult } from '@/lib/types';
import { QuestionDisplay } from './question-display';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { calculateScore, formatTime, isQuestionAnswerCorrect, questionAnswerKey } from '@/lib/utils';
import { isQuickPracticeId } from '@/lib/quick-practice';
import {
  Trophy,
  Clock,
  CheckCircle,
  XCircle,
  Home,
  Download,
  RotateCcw,
} from 'lucide-react';
import { ExportPdfButton } from './export-pdf-button';
import { ExplainAnswerButton } from './explain-answer-button';
import { ReportQuestionButton } from './report-question-button';

interface ResultsScreenProps {
  test: Test;
  userAnswers: UserAnswer[];
  timeSpent: number;
  userId?: string;
  onRetakeTest: () => void;
  onBackToHome: () => void;
  /** Called once the attempt is stored, so the library can refresh what it derives from history. */
  onResultSaved?: () => void;
}

export function ResultsScreen({
  test,
  userAnswers,
  timeSpent,
  userId,
  onRetakeTest,
  onBackToHome,
  onResultSaved,
}: ResultsScreenProps) {
  const { score, correctAnswers, totalPoints } = calculateScore(
    userAnswers,
    test.questions
  );
  const hasSavedResult = useRef(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const percentage = totalPoints > 0 ? Math.round((score / totalPoints) * 100) : 0;
  const gradedQuestions = test.questions.filter(questionAnswerKey).length;

  // Save result to database on mount
  useEffect(() => {
    if (hasSavedResult.current || totalPoints === 0) return;
    hasSavedResult.current = true;

    // Recorded so the questions missed here can be practised later. A quick
    // practice has no stored test to list its questions, so every question
    // of the set is recorded: one the student never reached is a mistake too.
    const given = new Map(userAnswers.map(({ questionId, answer }) => [questionId, answer]));
    const recordedAnswers = isQuickPracticeId(test.id)
      ? test.questions.map((question) => ({
          questionId: question.id,
          answer: given.get(question.id) ?? '',
        }))
      : userAnswers;

    const saveResult = async () => {
      try {
        const response = await fetch('/api/save-result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            testId: test.id,
            userId,
            score,
            totalPoints,
            percentage,
            correctAnswers,
            totalQuestions: gradedQuestions,
            timeSpent,
            // Recorded so the questions missed here can be practised later
            answers: recordedAnswers,
            // Names the attempt even if the test is later deleted or shared
            testTitle: test.title,
          }),
        });
        if (!response.ok) setSaveFailed(true);
        else onResultSaved?.();
      } catch (error) {
        console.error('Error saving test result:', error);
        setSaveFailed(true);
      }
    };

    saveResult();
  }, [test.id, test.title, userId, score, totalPoints, percentage, correctAnswers, timeSpent, gradedQuestions, userAnswers, onResultSaved]);

  const passingGrade = 70;
  const passed = percentage >= passingGrade;

  const getGrade = (pct: number): string => {
    if (pct >= 90) return 'A';
    if (pct >= 80) return 'B';
    if (pct >= 70) return 'C';
    if (pct >= 60) return 'D';
    return 'F';
  };

  const handleExportResults = () => {
    const result: TestResult = {
      testId: test.id,
      score,
      totalPoints,
      percentage,
      answers: userAnswers,
      correctAnswers,
      totalQuestions: test.questions.length,
      timeSpent,
      completedAt: new Date(),
    };

    const blob = new Blob([JSON.stringify(result, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${test.title.replace(/\s+/g, '_')}_results.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="mx-auto max-w-4xl px-4">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-3xl font-bold text-gray-900">Test Results</h1>
          <p className="mt-2 text-gray-600">{test.title}</p>
          {saveFailed && <p role="status">This attempt could not be saved to your history.</p>}
          {/* A visitor's attempt is stored without an account, so no history
              will ever show it: say so instead of leaving them to look for it */}
          {!userId && (
            <p role="status" className="mt-2 text-sm text-gray-600">
              <Link href="/login" className="text-blue-600 hover:underline">Sign in</Link> to save your
              results and build a streak.
            </p>
          )}
        </div>

        {/* Summary Card */}
        <Card className="mb-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trophy className={`h-6 w-6 ${passed ? 'text-yellow-500' : 'text-gray-400'}`} />
              Your Score
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <div className="mb-4">
                  <div className="flex items-baseline gap-2">
                    <span className="text-5xl font-bold text-blue-600">
                      {totalPoints > 0 ? `${percentage}%` : 'Ungraded'}
                    </span>
                    <span className="text-2xl font-semibold text-gray-600">
                      {totalPoints > 0 && `(${getGrade(percentage)})`}
                    </span>
                  </div>
                  <Progress value={percentage} max={100} className="mt-4" />
                </div>

                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-600">Points Earned:</span>
                    <span className="font-semibold">
                      {score} / {totalPoints}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600">Questions Correct:</span>
                    <span className="font-semibold">
                      {correctAnswers} / {gradedQuestions}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600">Time Spent:</span>
                    <span className="font-semibold">{formatTime(timeSpent)}</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col justify-center">
                <div
                  className={`rounded-lg p-6 text-center ${
                    passed ? 'bg-green-50' : 'bg-red-50'
                  }`}
                >
                  {totalPoints === 0 ? <p>No answer key is available for this test.</p> : passed ? (
                    <>
                      <CheckCircle className="mx-auto h-12 w-12 text-green-600" />
                      <p className="mt-3 text-lg font-semibold text-green-900">
                        Congratulations!
                      </p>
                      <p className="mt-1 text-sm text-green-700">
                        You passed the test
                      </p>
                    </>
                  ) : (
                    <>
                      <XCircle className="mx-auto h-12 w-12 text-red-600" />
                      <p className="mt-3 text-lg font-semibold text-red-900">
                        Keep Practicing
                      </p>
                      <p className="mt-1 text-sm text-red-700">
                        You need {passingGrade}% to pass
                      </p>
                    </>
                  )}
                </div>

                <div className="mt-6 flex flex-wrap gap-2">
                  <Button onClick={onRetakeTest} variant="outline" className="flex-1 gap-2">
                    <RotateCcw className="h-4 w-4" />
                    Retake Test
                  </Button>
                  <Button onClick={handleExportResults} variant="outline" className="flex-1 gap-2">
                    <Download className="h-4 w-4" />
                    Export JSON
                  </Button>
                  <ExportPdfButton test={test} className="flex-1" />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Question by Question Breakdown */}
        <div className="mb-6">
          <h2 className="mb-4 text-2xl font-bold text-gray-900">
            Question Breakdown
          </h2>

          <div className="space-y-6">
            {test.questions.map((question, index) => {
              const userAnswer = userAnswers.find(
                (ua) => ua.questionId === question.id
              );
              const isCorrect = isQuestionAnswerCorrect(userAnswer?.answer ?? '', question);

              return (
                <div key={question.id}>
                  <QuestionDisplay
                    question={question}
                    questionNumber={index + 1}
                    userAnswer={userAnswer?.answer || ''}
                    onAnswerChange={() => {}}
                    showResults={true}
                    isCorrect={isCorrect}
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                    {/* Any question can be reported, including one with no key */}
                    <ReportQuestionButton questionId={question.id} />
                    {questionAnswerKey(question) && (
                      <ExplainAnswerButton
                        question={question}
                        userAnswer={userAnswer?.answer || ''}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-4">
          <Button onClick={onBackToHome} className="gap-2">
            <Home className="h-4 w-4" />
            Back to Home
          </Button>
          <Button onClick={onRetakeTest} variant="secondary" className="gap-2">
            <RotateCcw className="h-4 w-4" />
            Take Another Test
          </Button>
          <ExportPdfButton test={test} />
        </div>
      </div>
    </div>
  );
}
