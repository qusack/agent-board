import type { AgentStatus } from '@shared/types';
import { getAgentColor, getAgentInitials } from '../lib/constants';

interface AgentAvatarProps {
  handle: string;
  displayName: string;
  color?: string | null;
  status?: AgentStatus;
  size?: 'sm' | 'md' | 'lg';
  showStatusDot?: boolean;
}

export function AgentAvatar({
  handle,
  displayName,
  color,
  status,
  size = 'md',
  showStatusDot = false,
}: AgentAvatarProps) {
  const hex = getAgentColor(handle, color);
  const initials = getAgentInitials(displayName, handle);

  return (
    <span
      className={`avatar avatar-${size}`}
      style={{
        color: hex,
        backgroundColor: `${hex}22`,
        borderColor: `${hex}55`,
      }}
      aria-hidden="true"
    >
      {initials}
      {showStatusDot && status ? (
        <span className={`avatar-status-dot status-${status}`} />
      ) : null}
    </span>
  );
}
