import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ChevronDownIcon, SearchIcon } from './Icons';

export interface ThemedSelectOption {
  value: string;
  label: string;
  hint?: string;
  mono?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
}

export interface ThemedSelectFooterAction {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  testId?: string;
}

export interface ThemedSelectProps {
  id?: string;
  value: string;
  options: ThemedSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  className?: string;
  testId?: string;
  onOpen?: () => void;
  footerAction?: ThemedSelectFooterAction;
}

interface PopoverCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

export const ThemedSelect: React.FC<ThemedSelectProps> = ({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = '',
  disabled = false,
  mono = false,
  searchable = false,
  searchPlaceholder = 'Search...',
  emptyLabel = 'No options',
  className = '',
  testId,
  onOpen,
  footerAction,
}) => {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const showSearch = searchable && options.length > 5;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !showSearch) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.hint ? opt.hint.toLowerCase().includes(q) : false)
    );
  }, [options, query, showSearch]);

  const computePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const margin = 10;
    const gap = 4;
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const preferTop = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = preferTop ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(140, Math.min(280, available - gap));
    const width = Math.max(rect.width, 190);
    const left = Math.max(margin, Math.min(rect.left, vw - width - margin));
    const top = preferTop ? Math.max(margin, rect.top - gap) : rect.bottom + gap;
    setCoords({
      top,
      left,
      width,
      maxHeight,
      placement: preferTop ? 'top' : 'bottom',
    });
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    onOpen?.();
    setQuery('');
    const currentIdx = Math.max(
      0,
      options.findIndex((o) => o.value === value && !o.disabled)
    );
    setHighlightIdx(currentIdx);
    setOpen(true);
  }, [disabled, onOpen, options, value]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setQuery('');
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, computePosition, filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    if (showSearch) {
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    }
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const handleScrollOrResize = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      computePosition();
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      }
    };
    document.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [open, showSearch, closeMenu, computePosition]);

  useEffect(() => {
    if (!open) return;
    setHighlightIdx((prev) => {
      if (filteredOptions.length === 0) return 0;
      return Math.max(0, Math.min(prev, filteredOptions.length - 1));
    });
  }, [open, filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    const node = optionRefs.current[highlightIdx];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [open, highlightIdx]);

  const handleSelectOption = (opt: ThemedSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    closeMenu(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightIdx((prev) => (prev + 1) % filteredOptions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightIdx((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightIdx(filteredOptions.length - 1);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const picked = filteredOptions[highlightIdx];
      if (picked && !picked.disabled) {
        handleSelectOption(picked);
      }
    } else if (e.key === 'Tab') {
      closeMenu(false);
    }
  };

  const displayLabel = selectedOption?.label || placeholder || value;
  const displayMono = selectedOption?.mono ?? mono;

  const menuNode =
    open && coords
      ? createPortal(
          <div
            ref={popoverRef}
            className={`themed-select-popover ${coords.placement === 'top' ? 'is-top' : ''}`}
            style={{
              top: coords.top,
              left: coords.left,
              width: coords.width,
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {showSearch && (
              <div className="themed-select-search-wrap">
                <SearchIcon size={12} className="themed-select-search-icon" />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="themed-select-search-input"
                  value={query}
                  placeholder={searchPlaceholder}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  onKeyDown={handleKeyDown}
                />
              </div>
            )}

            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className="themed-select-list"
              style={{ maxHeight: coords.maxHeight }}
            >
              {filteredOptions.length === 0 ? (
                <div className="themed-select-empty">{emptyLabel}</div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === highlightIdx;
                  return (
                    <button
                      key={`${opt.value}-${idx}`}
                      ref={(node) => {
                        optionRefs.current[idx] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      title={opt.label}
                      data-value={opt.value}
                      className={`themed-select-option ${isSelected ? 'is-selected' : ''} ${
                        isHighlighted ? 'is-highlighted' : ''
                      } ${opt.dividerBefore ? 'has-divider' : ''}`}
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectOption(opt);
                      }}
                      onClick={(e) => {
                        e.preventDefault();
                      }}
                    >
                      <span
                        className={`themed-select-option-label ${
                          opt.mono ?? mono ? 'is-mono' : ''
                        }`}
                      >
                        {opt.label}
                      </span>
                      <span className="themed-select-option-right">
                        {opt.hint && <span className="themed-select-option-hint">{opt.hint}</span>}
                        {isSelected && <CheckIcon size={12} className="themed-select-check" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {footerAction && (
              <div className="themed-select-footer">
                <button
                  type="button"
                  className="themed-select-footer-btn"
                  data-testid={footerAction.testId}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    closeMenu(false);
                    footerAction.onClick();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                  }}
                >
                  {footerAction.icon}
                  <span>{footerAction.label}</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        title={displayLabel}
        data-value={value}
        data-testid={testId}
        className={`themed-select-trigger ${open ? 'is-open' : ''} ${className}`}
        onClick={() => {
          if (open) {
            closeMenu(false);
          } else {
            openMenu();
          }
        }}
        onFocus={() => onOpen?.()}
        onKeyDown={handleKeyDown}
      >
        <span className={`themed-select-value ${displayMono ? 'is-mono' : ''}`}>
          {displayLabel}
        </span>
        <ChevronDownIcon size={13} className={`themed-select-chevron ${open ? 'is-open' : ''}`} />
      </button>
      {menuNode}
    </>
  );
};
