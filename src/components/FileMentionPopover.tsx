import React from 'react';
import { FileKindIcon } from './Icons';
import { getLanguageLabel } from '../panels/mediaUtils';
import type {
  ActiveAtMention,
  MentionFileCandidate,
  MentionPartition,
} from '../utils/workspaceMentions';

export interface FileMentionPopoverProps {
  activeMention: ActiveAtMention | null;
  partition: MentionPartition;
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (file: MentionFileCandidate) => void;
  className?: string;
  testId?: string;
  ticketsGroupTestId?: string;
  othersGroupTestId?: string;
  ariaLabel: string;
  title: string;
  emptyLabel: string;
  ticketsGroupLabel: string;
  othersGroupLabel: string;
  iconSize?: number;
}

export const FileMentionPopover: React.FC<FileMentionPopoverProps> = ({
  activeMention,
  partition,
  activeIndex,
  onHoverIndex,
  onSelect,
  className = 'chat-mention-popover',
  testId = 'file-mention-popover',
  ticketsGroupTestId = 'mention-tickets-group',
  othersGroupTestId = 'mention-others-group',
  ariaLabel,
  title,
  emptyLabel,
  ticketsGroupLabel,
  othersGroupLabel,
  iconSize = 13,
}) => {
  if (!activeMention) return null;

  const totalMatches = partition.flat.length;

  return (
    <div
      className={className}
      role="listbox"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      <div className="chat-mention-header">
        <span>{title}</span>
        <span className="muted-text">↑↓ · Enter · Esc</span>
      </div>
      {totalMatches === 0 ? (
        <div className="chat-mention-empty">{emptyLabel}</div>
      ) : (
        <div className="chat-mention-list">
          {partition.tickets.length > 0 && (
            <div className="mention-group-label" data-testid={ticketsGroupTestId}>
              {ticketsGroupLabel}
            </div>
          )}
          {partition.tickets.map((file, idx) => (
            <button
              key={file.rel_path}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`chat-mention-item ${idx === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => onHoverIndex(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(file);
              }}
            >
              <span className="chat-mention-icon">
                <FileKindIcon relPath={file.rel_path} size={iconSize} />
              </span>
              <span className="chat-mention-name">{file.name}</span>
              <span className="chat-mention-path" title={file.rel_path}>
                {file.dirLabel}
              </span>
              <span className="chat-mention-lang">
                {file.featureName ? file.featureName : 'ticket'}
              </span>
            </button>
          ))}

          {partition.otherFiles.length > 0 && (
            <div className="mention-group-label" data-testid={othersGroupTestId}>
              {othersGroupLabel}
            </div>
          )}
          {partition.otherFiles.map((file, relIdx) => {
            const idx = partition.tickets.length + relIdx;
            return (
              <button
                key={file.rel_path}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                className={`chat-mention-item ${idx === activeIndex ? 'active' : ''}`}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(file);
                }}
              >
                <span className="chat-mention-icon">
                  <FileKindIcon relPath={file.rel_path} size={iconSize} />
                </span>
                <span className="chat-mention-name">{file.name}</span>
                <span className="chat-mention-path" title={file.rel_path}>
                  {file.dirLabel}
                </span>
                <span className="chat-mention-lang">{getLanguageLabel(file.rel_path)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
