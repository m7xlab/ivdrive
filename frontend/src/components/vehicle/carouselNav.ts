/** Next index for a gallery of `count` images, wrapping at both ends. */
export function carouselStep(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/** "UNMODIFIED_EXTERIOR_FRONT" -> "Exterior front". */
export function viewTypeLabel(viewType: string | null | undefined): string {
  if (!viewType) return "";
  const words = viewType.toLowerCase().split(/[_\s]+/).filter((w) => w && w !== "unmodified");
  if (!words.length) return "";
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
