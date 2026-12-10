import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnchoredOverlay, Button, TextInput } from '@primer/react';
import { ChevronDownIcon, SearchIcon } from '@primer/octicons-react';

export interface SearchableSelectOption {
  value: string;
  label: string;
}

interface SearchableSelectProps {
  ariaLabel: string;
  /** Use an existing heading as the accessible label. */
  ariaLabelledBy?: string;
  value: string;
  options: SearchableSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  size?: 'small' | 'medium';
  disabled?: boolean;
  width?: 'small' | 'medium' | 'large';
}

/** A select whose options can be filtered, for lists too long to scan. */
export function SearchableSelect({
  ariaLabel,
  ariaLabelledBy,
  value,
  options,
  onChange,
  placeholder = 'Select…',
  size,
  disabled,
  width = 'medium',
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = options.find((option) => option.value === value);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
  }, [options, query]);

  useEffect(() => setActiveIndex(0), [query, open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const choose = (option: SearchableSelectOption) => {
    onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => Math.max(0, Math.min(filtered.length - 1, current + 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => Math.max(0, current - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (filtered[activeIndex]) choose(filtered[activeIndex]);
    }
  };

  return (
    <AnchoredOverlay
      open={open}
      onOpen={() => {
        setQuery('');
        setOpen(true);
      }}
      onClose={() => setOpen(false)}
      width={width}
      renderAnchor={(anchorProps) => (
        <Button
          {...anchorProps}
          size={size}
          disabled={disabled}
          trailingVisual={ChevronDownIcon}
          aria-label={ariaLabelledBy ? undefined : ariaLabel}
          aria-labelledby={ariaLabelledBy}
        >
          {selected?.label ?? placeholder}
        </Button>
      )}
    >
      <div className="searchable-select">
        <TextInput
          autoFocus
          block
          leadingVisual={SearchIcon}
          aria-label={`Filter ${ariaLabel}`}
          placeholder="Filter…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="searchable-select-list" role="listbox" aria-label={ariaLabel} ref={listRef}>
          {filtered.length === 0 ? <span className="searchable-select-empty">No matches.</span> : null}
          {filtered.map((option, index) => (
            <button
              type="button"
              key={option.value}
              data-index={index}
              role="option"
              aria-selected={option.value === value}
              className={`searchable-select-option${index === activeIndex ? ' active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(option)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    </AnchoredOverlay>
  );
}
