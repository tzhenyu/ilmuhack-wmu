// Shared DriveFile shape used by the dashboard and the preview cache.
// (workspace-shell declares its own identical type; kept separate to avoid
// a client component ↔ lib import cycle.)
export type DriveFile = {
  id: string;
  name: string;
  isFolder?: boolean;
  mimeType: string;
  size: string | number | null;
  modifiedTime: string | null;
};
