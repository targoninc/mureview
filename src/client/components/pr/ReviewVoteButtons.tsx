import { IconButton } from '@primer/react';
import { CheckCircleIcon, CircleSlashIcon, ClockIcon, XCircleIcon } from '@primer/octicons-react';
import type { ReviewVote } from '../../../shared/types';

export type ReviewVoteAction = ReviewVote | 'none';

type VoteIcon = typeof CheckCircleIcon;

export const voteOptions: Array<{ vote: ReviewVote; label: string; icon: VoteIcon; className: string }> = [
  { vote: 'approve', label: 'Approve', icon: CheckCircleIcon, className: 'vote-icon-approve' },
  { vote: 'waiting', label: 'Waiting', icon: ClockIcon, className: 'vote-icon-waiting' },
  { vote: 'reject', label: 'Reject', icon: XCircleIcon, className: 'vote-icon-reject' },
];

const voteActions: Array<{ vote: ReviewVoteAction; label: string; icon: VoteIcon; className: string }> = [
  ...voteOptions,
  { vote: 'none', label: 'No decision', icon: CircleSlashIcon, className: 'vote-icon-none' },
];

export function ReviewVoteButtons({
  vote,
  busy,
  pending,
  onVote,
}: {
  vote: ReviewVote | null;
  busy?: boolean;
  /** The decision currently being written to the forge. */
  pending?: ReviewVoteAction | null;
  onVote: (vote: ReviewVoteAction) => void;
}) {
  return (
    <div className="row vote-buttons" style={{ gap: 4 }}>
      {voteActions.map((option) => {
        const active = option.vote === 'none' ? vote === null : vote === option.vote;
        return (
          <IconButton
            key={option.vote}
            icon={option.icon}
            className={`vote-button ${option.className}${active ? ' vote-button-active' : ''}`}
            aria-label={option.label}
            title={option.label}
            disabled={busy}
            loading={pending === option.vote}
            loadingAnnouncement={`Saving ${option.label.toLowerCase()}`}
            onClick={() => onVote(option.vote)}
          />
        );
      })}
    </div>
  );
}
