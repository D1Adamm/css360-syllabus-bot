import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../ui/Icon';

export interface SectionPickerProps {
  id: string;
  describedBy?: string;
  /** The headings of the syllabus, in its order. */
  sections: string[];
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/**
 * A text field that offers the headings of the syllabus. Pressing it shows all
 * of them, typing keeps the ones that match, and anything else can be typed.
 */
export function SectionPicker({ id, describedBy, sections, value, disabled, onChange }: SectionPickerProps) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** Something was typed since it opened, so the list is a search. */
  const [typed, setTyped] = useState(false);
  const [at, setAt] = useState(-1);

  const needle = value.trim().toLowerCase();
  const shown = typed && needle ? sections.filter((one) => one.toLowerCase().includes(needle)) : sections;
  const done = typed && shown.length === 1 && shown[0]!.toLowerCase() === needle;
  const showing = open && !disabled && shown.length > 0 && !done;

  useEffect(() => {
    if (showing) {
      // It opens near the end of the page, where it may not fit yet.
      listRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [showing]);

  useEffect(() => {
    if (showing && at >= 0) {
      listRef.current?.children[at]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [showing, at]);

  function show() {
    if (!open) {
      setTyped(false);
      setAt(-1);
      setOpen(true);
    }
  }

  function pick(section: string) {
    onChange(section);
    setOpen(false);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!showing) {
        show();
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setAt((current) => (current === -1 && step === -1 ? shown.length - 1 : (current + step + shown.length) % shown.length));
    } else if (event.key === 'Enter' && showing && at >= 0) {
      event.preventDefault();
      pick(shown[at]!);
    } else if (event.key === 'Escape' && showing) {
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <>
      <input
        id={id}
        role="combobox"
        aria-describedby={describedBy}
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={showing && at >= 0 ? `${listId}-${at}` : undefined}
        autoComplete="off"
        value={value}
        disabled={disabled}
        maxLength={120}
        onClick={show}
        onChange={(event) => {
          onChange(event.target.value);
          setTyped(true);
          setAt(-1);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      {sections.length > 0 && <Icon name="next" size={18} />}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Parts of the syllabus"
        className="popup picker"
        data-open={showing}
        // Pressing the list must not take focus from the field, which would close it first.
        onMouseDown={(event) => event.preventDefault()}
      >
        {shown.map((section, index) => (
          <div
            key={section}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={section === value}
            data-active={index === at}
            onClick={() => pick(section)}
          >
            {section}
          </div>
        ))}
      </div>
    </>
  );
}
