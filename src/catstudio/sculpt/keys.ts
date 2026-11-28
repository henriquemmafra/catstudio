/** CatStudio — atalhos de teclado da escultura do 3D. */

/** Ctrl+Z (ou Cmd+Z), fora de campos de texto. */
export function isUndoKey(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return false;
  if (event.key.toLowerCase() !== 'z') return false;
  const target = event.target as HTMLElement | null;
  return !target?.closest?.('input, textarea, [contenteditable="true"]');
}
