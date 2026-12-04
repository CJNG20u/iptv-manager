import type { PlaylistAssignment, PlaylistFolder, PlaylistOrganization } from '../types/iptv';
import { folderPath } from '../services/playlistFolders';

export function PlaylistOrganizationSelect({ value, onChange, folders = [], disabled }: {
  value: PlaylistAssignment;
  onChange: (value: PlaylistAssignment) => void;
  folders?: PlaylistFolder[];
  disabled?: boolean;
}) {
  const selected = value.organization === 'folder' && value.folderId ? `folder:${value.folderId}` : value.organization;
  return (
    <label className="flex flex-wrap items-center gap-2 text-xs text-neutral-700 dark:text-neutral-200">
      <span>Organization</span>
      <select
        aria-label="Organization"
        value={selected}
        disabled={disabled}
        onChange={event => {
          const option = event.target.value;
          onChange(option.startsWith('folder:')
            ? { organization: 'folder', folderId: option.slice(7) }
            : { organization: option as PlaylistOrganization });
        }}
        className="rounded-lg border border-neutral-200 dark:border-[#2D333B] bg-white dark:bg-[#171A1D] px-2 py-1"
      >
        <option value="country_category">Country and Category</option>
        <option value="category">Category</option>
        <option value="country">Country only</option>
        <option value="ungrouped">Ungrouped</option>
        {folders.length === 0 ? <option value="folder" disabled>Custom folder (create one in the playlist)</option> : (
          <optgroup label="Custom folders">
            {folders.map(folder => <option key={folder.id} value={`folder:${folder.id}`}>{folderPath(folder.id, folders)}</option>)}
          </optgroup>
        )}
      </select>
    </label>
  );
}
