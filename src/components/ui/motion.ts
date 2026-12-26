/**
 * Small one-off movements that answer something the person did. For anything
 * that is simply open or closed, use a CSS transition instead.
 */
export function animate(
  element: Element | null | undefined,
  frames: Keyframe[],
  options: KeyframeAnimationOptions = {},
): void {
  // jsdom has neither function, and people can ask their computer for less motion.
  if (
    !element ||
    typeof element.animate !== 'function' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  element.animate(frames, {
    duration: 480,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    fill: 'backwards',
    ...options,
  });
}
