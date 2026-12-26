/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { LONGEST_HOLD_MS, PageSwap } from './PageSwap';

const before = () => document.querySelector('.page-swap__before');
const loading = <p data-loading>Loading</p>;

const swap = (path: string, page: React.ReactNode) => <PageSwap path={path}>{page}</PageSwap>;

describe('PageSwap', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps the page before on screen until the next one has loaded', async () => {
    const { rerender } = render(swap('/a', <h1>Questions</h1>));
    rerender(swap('/b', loading));
    expect(before()).toHaveTextContent('Questions');
    rerender(swap('/b', <h1>Model</h1>));
    await vi.waitFor(() => expect(before()).toBeNull());
    expect(screen.getByRole('heading')).toHaveTextContent('Model');
  });

  it('keeps nothing when the next page is there at once', () => {
    const { rerender } = render(swap('/a', <h1>Questions</h1>));
    rerender(swap('/b', <h1>Ask</h1>));
    expect(before()).toBeNull();
  });

  it('lets the loading line show when the server is slow', () => {
    vi.useFakeTimers();
    const { rerender } = render(swap('/a', <h1>Questions</h1>));
    rerender(swap('/b', loading));
    act(() => vi.advanceTimersByTime(LONGEST_HOLD_MS - 1));
    expect(before()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(before()).toBeNull();
    expect(screen.getByText('Loading')).toBeInTheDocument();
  });

  it('still shows the last loaded page when somebody clicks on before the next is ready', () => {
    const { rerender } = render(swap('/a', <h1>Questions</h1>));
    rerender(swap('/b', loading));
    rerender(swap('/c', loading));
    expect(document.querySelectorAll('.page-swap__before')).toHaveLength(1);
    expect(before()).toHaveTextContent('Questions');
  });

  it('leaves a copy nobody can use, with what was typed still in it', () => {
    const { rerender } = render(swap('/a', <label htmlFor="q">Question<input id="q" /></label>));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'When is the exam?' } });
    rerender(swap('/b', loading));
    expect(before()).toHaveAttribute('aria-hidden', 'true');
    expect(before()!.querySelector('input')).toHaveValue('When is the exam?');
    expect(document.getElementById('q')).toBeNull();
  });

  it('does nothing while somebody stays on a page', () => {
    const { rerender } = render(swap('/a', <h1>Questions</h1>));
    rerender(swap('/a', loading));
    expect(before()).toBeNull();
  });
});
