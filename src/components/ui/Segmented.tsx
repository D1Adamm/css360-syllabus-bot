import { SlidingHighlight } from './SlidingHighlight';

export interface SegmentedOption<Id extends string> {
  id: Id;
  label: string;
  count?: number;
}

export interface SegmentedProps<Id extends string> {
  /** What the choice is about, for screen readers. */
  label: string;
  options: SegmentedOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  className?: string;
}

/** A few views of the same thing, one shown at a time. The highlight slides to the pick. */
export function Segmented<Id extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: SegmentedProps<Id>) {
  return (
    <div className={className ? `seg ${className}` : 'seg'} role="group" aria-label={label}>
      <SlidingHighlight watch={`${value} ${options.map((o) => o.count ?? '').join(' ')}`} />
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          data-current={option.id === value}
          aria-pressed={option.id === value}
          onClick={() => onChange(option.id)}
        >
          {option.label}
          {option.count !== undefined && <> {option.count}</>}
        </button>
      ))}
    </div>
  );
}
