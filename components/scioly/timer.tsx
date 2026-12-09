'use client';

import React, { useEffect, useRef } from 'react';
import { formatTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Clock, Pause, Play } from 'lucide-react';

interface TimerProps {
  totalTime: number; // in seconds
  isRunning: boolean;
  onToggle: () => void;
  onTimeUpdate: (time: number) => void;
  onTimeUp?: () => void;
  timeRemaining: number;
}

export function Timer({
  totalTime,
  isRunning,
  onToggle,
  onTimeUpdate,
  onTimeUp,
  timeRemaining,
}: TimerProps) {
  const hasTriggeredTimeUp = useRef(false);
  const callbacks = useRef({ onTimeUpdate, onTimeUp, timeRemaining });

  useEffect(() => {
    callbacks.current = { onTimeUpdate, onTimeUp, timeRemaining };
  }, [onTimeUpdate, onTimeUp, timeRemaining]);

  useEffect(() => {
    if (!isRunning || callbacks.current.timeRemaining <= 0) return;

    let lastTime = callbacks.current.timeRemaining;
    const deadline = Date.now() + lastTime * 1000;
    const update = () => {
      const newTime = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (newTime === lastTime) return;
      lastTime = newTime;
      callbacks.current.onTimeUpdate(newTime);
      if (newTime === 0 && !hasTriggeredTimeUp.current) {
        hasTriggeredTimeUp.current = true;
        callbacks.current.onTimeUp?.();
      }
    };

    const interval = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, [isRunning]);

  const percentage = totalTime > 0 ? (timeRemaining / totalTime) * 100 : 0;
  const isLowTime = percentage < 20;
  const isMediumTime = percentage < 50 && percentage >= 20;

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Clock className="h-5 w-5 text-gray-600" />
          <span className="text-sm font-medium text-gray-600">Time Remaining</span>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={onToggle}
          className="gap-2"
        >
          {isRunning ? (
            <>
              <Pause className="h-4 w-4" />
              Pause
            </>
          ) : (
            <>
              <Play className="h-4 w-4" />
              Resume
            </>
          )}
        </Button>
      </div>

      <div className="mt-4">
        <div
          className={`text-4xl font-mono font-bold ${
            isLowTime
              ? 'text-red-600'
              : isMediumTime
              ? 'text-yellow-600'
              : 'text-blue-600'
          }`}
        >
          {formatTime(timeRemaining)}
        </div>

        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-gray-200">
          <div
            className={`h-full transition-all duration-300 ${
              isLowTime
                ? 'bg-red-600'
                : isMediumTime
                ? 'bg-yellow-500'
                : 'bg-blue-600'
            }`}
            style={{ width: `${percentage}%` }}
          />
        </div>
      </div>

      {timeRemaining === 0 && (
        <div className="mt-3 rounded-md bg-red-50 p-3 text-center">
          <p className="text-sm font-medium text-red-800">Time&apos;s up!</p>
        </div>
      )}
    </Card>
  );
}
