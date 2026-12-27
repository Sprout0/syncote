interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Size {
  width: number;
  height: number;
}

const EDGE = 4;
/** Room above the selection for its rotate handle */
const GAP_ABOVE = 34;
const GAP_BELOW = 14;

/** Where the selection's toolbar goes (page px): above, else below, always inside the page */
export function placeSelectionBar(selection: Box, bar: Size, page: Size): { left: number; top: number } {
  const left = Math.max(EDGE, Math.min(selection.left, page.width - bar.width - EDGE));
  const above = selection.top - GAP_ABOVE - bar.height;
  const below = selection.bottom + GAP_BELOW;
  const top =
    above >= EDGE ? above : below + bar.height <= page.height - EDGE ? below : EDGE;
  return { left, top };
}
