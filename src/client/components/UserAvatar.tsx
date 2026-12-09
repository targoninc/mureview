import { Avatar } from '@primer/react';

/**
 * An avatar that stays circular wherever it is used, with the name as its
 * accessible label. An account without an avatar shows its initials.
 */
export function UserAvatar({
  src,
  name,
  size = 20,
  className,
}: {
  src?: string | null;
  name: string;
  size?: number;
  className?: string;
}) {
  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';
  return (
    <span className={className ? `user-avatar ${className}` : 'user-avatar'}>
      {src ? (
        <Avatar src={src} size={size} alt={name} />
      ) : (
        <span
          className="user-avatar-fallback"
          style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)) }}
          role="img"
          aria-label={name}
          title={name}
        >
          {initials}
        </span>
      )}
    </span>
  );
}
