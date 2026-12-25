/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { PrimaryNav } from './PrimaryNav';

afterEach(cleanup);

describe('PrimaryNav menu', () => {
  function openMenu() {
    render(
      <MemoryRouter>
        <PrimaryNav items={[{ to: '/a', label: 'Compare', icon: 'compare' }]} />
        <p>Page</p>
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name: 'Menu' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    return button;
  }

  it('closes with Escape and goes back to the button', () => {
    const button = openMenu();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('closes on a press outside, not on one inside', () => {
    const button = openMenu();
    fireEvent.mouseDown(screen.getByRole('link', { name: 'Compare' }));
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.mouseDown(screen.getByText('Page'));
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});
