import { Component, createRef, type ReactNode } from 'react';

/** How long the page before may stay. After this the next one shows, loading or not. */
export const LONGEST_HOLD_MS = 700;

interface PageSwapProps {
  /** Which page this is. A change of it is a change of page. */
  path: string;
  children: ReactNode;
}

/**
 * Keeps the page somebody leaves on screen until the next one has loaded.
 *
 * Every page asks the server for its information when it opens, which takes
 * about a tenth of a second. Without this the screen went empty for that long.
 * What stays is a picture of the page: a copy without behavior, over the new
 * page, which loads underneath and is faded to once nothing in it is marked
 * `data-loading`.
 */
export class PageSwap extends Component<PageSwapProps> {
  private readonly page = createRef<HTMLDivElement>();
  private before: HTMLElement | null = null;
  private stopWaiting: (() => void) | null = null;

  getSnapshotBeforeUpdate(previous: PageSwapProps): HTMLElement | null {
    if (previous.path === this.props.path || !this.page.current) {
      return null;
    }
    // Left again before it had loaded: what is on screen is still the page before that.
    return this.stopWaiting ? this.before : pictureOf(this.page.current);
  }

  componentDidUpdate(_previous: PageSwapProps, _state: unknown, picture: HTMLElement | null) {
    const page = this.page.current;
    if (!picture || !page) {
      return;
    }
    if (picture !== this.before) {
      this.before?.remove();
    }
    this.stopWaiting?.();
    this.before = picture;
    page.parentElement?.append(picture);

    const loading = () => page.querySelector('[data-loading]') !== null;
    const show = () => {
      this.stopWaiting?.();
      fadeAway(picture);
    };
    if (!loading()) {
      show();
      return;
    }
    const observer = new MutationObserver(() => !loading() && show());
    observer.observe(page, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-loading'] });
    const timer = window.setTimeout(show, LONGEST_HOLD_MS);
    this.stopWaiting = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      this.stopWaiting = null;
    };
  }

  componentWillUnmount() {
    this.stopWaiting?.();
    this.before?.remove();
  }

  render() {
    return (
      <div className="page-swap">
        <div ref={this.page}>{this.props.children}</div>
      </div>
    );
  }
}

function pictureOf(page: HTMLElement): HTMLElement {
  const picture = page.cloneNode(true) as HTMLElement;
  const typed = 'input, textarea, select';
  const originals = page.querySelectorAll<HTMLInputElement>(typed);
  picture.querySelectorAll<HTMLInputElement>(typed).forEach((field, index) => {
    // Two groups of choices with one name would undo each other.
    field.removeAttribute('name');
    if (field.type !== 'file') {
      field.value = originals[index].value;
    }
    field.checked = originals[index].checked;
  });
  picture.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  picture.className = 'page-swap__before';
  picture.inert = true;
  picture.setAttribute('aria-hidden', 'true');
  // The next page starts at the top; this one stays where it was scrolled to.
  if (window.scrollY > 0) {
    picture.style.top = `${-window.scrollY}px`;
  }
  return picture;
}

function fadeAway(picture: HTMLElement) {
  if (
    typeof picture.animate !== 'function' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    picture.remove();
    return;
  }
  picture.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out' }).finished.then(
    () => picture.remove(),
    () => picture.remove(),
  );
}
