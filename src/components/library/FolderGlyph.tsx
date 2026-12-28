import { Folder as FolderIcon } from 'lucide-react';

/** Folder icon, tinted when the folder has a colour */
export function FolderGlyph({ color, size = 15 }: { color?: string; size?: number }) {
  return color ? (
    <FolderIcon size={size} color={color} fill={`${color}55`} />
  ) : (
    <FolderIcon size={size} />
  );
}
