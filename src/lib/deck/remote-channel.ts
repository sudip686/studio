// Presenter remote: a second window (or tab) on the same browser drives the
// deck over a BroadcastChannel and mirrors the current chapter.
export const REMOTE_CHANNEL = 'tanga-remote';

export type RemoteCommand =
  | {type: 'next'}
  | {type: 'prev'}
  | {type: 'goto'; index: number}
  | {type: 'inspect'}
  | {type: 'hello'};

export type RemoteState = {type: 'state'; index: number; total: number; label: string; act: string};

export const isRemoteCommand = (value: unknown): value is RemoteCommand => {
  if (!value || typeof value !== 'object') return false;
  const v = value as {type?: unknown; index?: unknown};
  if (v.type === 'goto') return Number.isInteger(v.index);
  return v.type === 'next' || v.type === 'prev' || v.type === 'inspect' || v.type === 'hello';
};

export const isRemoteState = (value: unknown): value is RemoteState => {
  const v = value as Partial<RemoteState> | null;
  return !!v && v.type === 'state' && Number.isInteger(v.index) && Number.isInteger(v.total) && typeof v.label === 'string';
};
