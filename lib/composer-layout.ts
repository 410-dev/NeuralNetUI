/** Reserve about one full-width character before inline text would wrap. */
export const COMPOSER_PREWRAP_RESERVE_PX = 18;

export function shouldExpandComposer(stackedRows: boolean, draft: string, availableWidth: number, measuredTextWidth: number): boolean {
  return stackedRows || draft.includes("\n") || availableWidth < 150 || measuredTextWidth + COMPOSER_PREWRAP_RESERVE_PX >= availableWidth;
}

/**
 * Whether the composer is open now. It opens as soon as the text needs room and, once open, stays open while anything
 * is written in it: only an empty field folds it back to one row, so deleting a few words never makes it jump.
 */
export function nextComposerExpanded(expanded: boolean, stackedRows: boolean, draft: string, availableWidth: number, measuredTextWidth: number): boolean {
  return expanded && draft !== "" || shouldExpandComposer(stackedRows, draft, availableWidth, measuredTextWidth);
}
