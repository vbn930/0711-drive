/** Keyboard and assistive activation can produce a click with detail zero.
 * Touch-generated clicks can also have detail zero: identify pointer provenance first. */
export function isNonPointerActivation(event: MouseEvent): boolean {
  const click = event as MouseEvent & {
    pointerType?: string;
    pointerId?: number;
    sourceCapabilities?: { firesTouchEvents: boolean } | null;
  };
  return click.detail === 0 && !click.pointerType
    && !(typeof click.pointerId === 'number' && click.pointerId >= 0)
    && !click.sourceCapabilities?.firesTouchEvents;
}
