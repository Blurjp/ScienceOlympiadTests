'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Test, UserAnswer } from '@/lib/types';
import { OriginalPage } from './original-page';
import { QuestionDisplay } from './question-display';
import { Timer } from './timer';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ChevronLeft, ChevronRight, CheckCircle } from 'lucide-react';
import { ExportPdfButton } from './export-pdf-button';
import type { TestProgress } from '@/lib/test-progress';

interface TestViewerProps {
  test: Test;
  onSubmit: (answers: UserAnswer[], timeSpent: number) => void;
  onBack: () => void;
  /** Where an interrupted attempt left off. Read once, on mount. */
  initialProgress?: TestProgress | null;
  /** Called on mount and whenever an answer, the question or the clock changes. */
  onProgress?: (progress: TestProgress) => void;
}

export function TestViewer({ test, onSubmit, onBack, initialProgress, onProgress }: TestViewerProps) {
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(initialProgress?.questionIndex ?? 0);
  const [userAnswers, setUserAnswers] = useState<UserAnswer[]>(initialProgress?.answers ?? []);
  const [timeRemaining, setTimeRemaining] = useState(initialProgress?.timeRemaining ?? test.totalTime);
  const [isTimerRunning, setIsTimerRunning] = useState(initialProgress?.isTimerRunning ?? true);
  const [confirmingSubmit, setConfirmingSubmit] = useState(false);
  const timerBeforePrompt = useRef(true);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const keepWorkingRef = useRef<HTMLButtonElement>(null);
  const returnFocusToSubmit = useRef(false);

  const reportProgress = useRef(onProgress);
  useEffect(() => {
    reportProgress.current = onProgress;
  }, [onProgress]);
  useEffect(() => {
    reportProgress.current?.({
      answers: userAnswers,
      questionIndex: currentQuestionIndex,
      timeRemaining,
      // The submit prompt stops the clock; a refresh there must not leave it stopped
      isTimerRunning: confirmingSubmit ? timerBeforePrompt.current : isTimerRunning,
    });
  }, [userAnswers, currentQuestionIndex, timeRemaining, isTimerRunning, confirmingSubmit]);

  const currentQuestion = test.questions[currentQuestionIndex];
  const source = currentQuestion.source;
  const progress = ((currentQuestionIndex + 1) / test.questions.length) * 100;

  const handleAnswerChange = (answer: string) => {
    const existingAnswerIndex = userAnswers.findIndex(
      (ua) => ua.questionId === currentQuestion.id
    );

    if (existingAnswerIndex >= 0) {
      const newAnswers = [...userAnswers];
      newAnswers[existingAnswerIndex].answer = answer;
      setUserAnswers(newAnswers);
    } else {
      setUserAnswers([...userAnswers, { questionId: currentQuestion.id, answer }]);
    }
  };

  const currentAnswer = userAnswers.find(
    (ua) => ua.questionId === currentQuestion.id
  )?.answer || '';

  const moveToQuestion = (index: number) => {
    // Leaving the last question answers the prompt with "not yet"
    if (confirmingSubmit) closePrompt();
    setCurrentQuestionIndex(index);
  };

  const handleNext = () => {
    if (currentQuestionIndex < test.questions.length - 1) {
      moveToQuestion(currentQuestionIndex + 1);
    }
  };

  const handlePrevious = () => {
    if (currentQuestionIndex > 0) {
      moveToQuestion(currentQuestionIndex - 1);
    }
  };

  const handleSubmit = () => {
    // Asking must not cost time: the native dialog this replaced froze the
    // countdown too
    timerBeforePrompt.current = isTimerRunning;
    setIsTimerRunning(false);
    setConfirmingSubmit(true);
  };

  const closePrompt = () => {
    setConfirmingSubmit(false);
    setIsTimerRunning(timerBeforePrompt.current);
  };

  const keepWorking = () => {
    closePrompt();
    returnFocusToSubmit.current = true;
  };

  const confirmSubmit = () => {
    setConfirmingSubmit(false);
    setIsTimerRunning(false);
    onSubmit(userAnswers, test.totalTime - timeRemaining);
  };

  // The prompt lives in the page rather than in window.confirm(), which blocks
  // the page and is dismissed silently by browsers and tools that do not
  // handle it. Focus moves to the safe choice when the prompt opens and back
  // to "Submit Test" when it closes unanswered.
  useEffect(() => {
    if (confirmingSubmit) keepWorkingRef.current?.focus();
  }, [confirmingSubmit]);

  useEffect(() => {
    if (!confirmingSubmit && returnFocusToSubmit.current) {
      returnFocusToSubmit.current = false;
      submitButtonRef.current?.focus();
    }
  }, [confirmingSubmit]);

  const handleTimeUp = () => {
    setIsTimerRunning(false);
    const timeSpent = test.totalTime;
    // Auto-submit when time is up (no confirmation needed)
    onSubmit(userAnswers, timeSpent);
  };

  const answeredQuestions = userAnswers.filter(ua => ua.answer.trim() !== '').length;

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className={`mx-auto px-4 ${test.questions.some((q) => q.source) ? 'max-w-7xl' : 'max-w-4xl'}`}>
        {/* Header */}
        <div className="mb-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" onClick={onBack}>
              ← Back to Browse
            </Button>
            <ExportPdfButton test={test} />
          </div>
          <h1 className="text-3xl font-bold text-gray-900">{test.title}</h1>
          <p className="mt-2 text-gray-600">{test.description}</p>
        </div>

        {/* Timer */}
        <div className="mb-6">
          <Timer
            totalTime={test.totalTime}
            timeRemaining={timeRemaining}
            isRunning={isTimerRunning}
            onToggle={() => setIsTimerRunning(!isTimerRunning)}
            onTimeUpdate={setTimeRemaining}
            onTimeUp={handleTimeUp}
          />
        </div>

        {/* Progress */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-700">
              Question {currentQuestionIndex + 1} of {test.questions.length}
            </span>
            <span className="text-sm text-gray-600">
              {answeredQuestions} / {test.questions.length} answered
            </span>
          </div>
          <Progress value={progress} max={100} />
        </div>

        {/* Question */}
        <div className={source ? 'flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6' : ''}>
          {/* No box of its own on a phone, so the buttons stay in reach over the picture too */}
          <div className={source ? 'contents lg:block lg:min-w-0' : ''}>
            <QuestionDisplay
              question={currentQuestion}
              questionNumber={currentQuestionIndex + 1}
              userAnswer={currentAnswer}
              onAnswerChange={handleAnswerChange}
            />

            {/* Navigation: right under the question, never below the much taller
                original page, and in reach while a long question scrolls */}
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-4 bg-gray-50 py-3">
              <Button
                variant="outline"
                onClick={handlePrevious}
                disabled={currentQuestionIndex === 0}
                className="gap-2"
              >
                <ChevronLeft className="h-4 w-4" />
                Previous
              </Button>

              <div className="flex gap-2">
                {currentQuestionIndex === test.questions.length - 1 ? (
                  confirmingSubmit ? null : (
                    <Button
                      ref={submitButtonRef}
                      onClick={handleSubmit}
                      className="gap-2"
                      variant="default"
                    >
                      <CheckCircle className="h-4 w-4" />
                      Submit Test
                    </Button>
                  )
                ) : (
                  <Button
                    onClick={handleNext}
                    className="gap-2"
                  >
                    Next
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>

            {/* Submit confirmation: in the page, next to the button that asked for it */}
            {confirmingSubmit && (
              <div
                role="group"
                aria-labelledby="submit-test-question"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    keepWorking();
                  }
                }}
                className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-4"
              >
                <p id="submit-test-question" role="alert" className="min-w-[16rem] flex-1 text-sm text-gray-700">
                  Are you sure you want to submit your test? This action cannot be undone.
                </p>
                <Button ref={keepWorkingRef} variant="outline" onClick={keepWorking}>
                  Keep working
                </Button>
                <Button onClick={confirmSubmit} className="gap-2">
                  <CheckCircle className="h-4 w-4" />
                  Submit test
                </Button>
              </div>
            )}
          </div>
          {source && (
            // On a phone a needed picture comes before the question
            <div className={`min-w-0 ${source.figure ? 'order-first lg:order-none' : ''}`}>
              <OriginalPage source={source} />
            </div>
          )}
        </div>

        {/* Question Navigator */}
        <div className="mt-8 rounded-lg border border-gray-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-medium text-gray-700">Question Navigator</h3>
          <div className="grid grid-cols-10 gap-2">
            {test.questions.map((q, index) => {
              const isAnswered = userAnswers.some(
                ua => ua.questionId === q.id && ua.answer.trim() !== ''
              );
              const isCurrent = index === currentQuestionIndex;

              return (
                <button
                  key={q.id}
                  onClick={() => moveToQuestion(index)}
                  className={`h-10 w-10 rounded-md text-sm font-medium transition-colors ${
                    isCurrent
                      ? 'bg-blue-600 text-white'
                      : isAnswered
                      ? 'bg-green-100 text-green-800 hover:bg-green-200'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {index + 1}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
