'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search } from 'lucide-react';

export type DivisionFilter = 'all' | 'B' | 'C';

const DIVISION_LABELS: Record<'B' | 'C', string> = {
  B: 'Division B',
  C: 'Division C',
};

/** "All divisions" plus one pill per division the data actually contains,
 * so nobody can filter into a guaranteed-empty result. */
export function DivisionPills({
  value,
  onChange,
  available,
}: {
  value: DivisionFilter;
  onChange: (next: DivisionFilter) => void;
  available: readonly string[];
}) {
  const divisions = (['B', 'C'] as const).filter((d) => available.includes(d));
  if (divisions.length === 0) return null;

  const options: { value: DivisionFilter; label: string }[] = [
    { value: 'all', label: 'All divisions' },
    ...divisions.map((d) => ({ value: d, label: DIVISION_LABELS[d] })),
  ];

  return (
    <div role="group" aria-label="Filter by division" className="flex flex-wrap gap-2">
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          size="sm"
          variant={value === option.value ? 'default' : 'outline'}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

/** Native select styled to match the Input primitive. */
export function SelectField({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  options: SelectOption[];
  className?: string;
}) {
  return (
    <label className={`block min-w-[150px] flex-1 ${className ?? ''}`}>
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SearchInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
}) {
  const id = useId();
  return (
    <div className="relative min-w-[220px] flex-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
      />
      <Input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="pl-9"
      />
    </div>
  );
}
