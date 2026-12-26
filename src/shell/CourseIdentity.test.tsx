/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { CourseIdentity } from './CourseIdentity';

afterEach(cleanup);

describe('CourseIdentity', () => {
  it('names nothing until the course has been read', () => {
    render(<CourseIdentity loading title="Software Engineering" term="Winter 2026" />);
    expect(screen.getByTestId('course-identity-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Software Engineering')).not.toBeInTheDocument();
    expect(screen.queryByText('Winter 2026')).not.toBeInTheDocument();
  });

  it('shows the code, title and term once read', () => {
    render(<CourseIdentity name="Css 360" title="Software Engineering" term="Winter 2026" />);
    expect(screen.getByText('CSS 360')).toBeInTheDocument();
    expect(screen.getByText('Software Engineering')).toBeInTheDocument();
    expect(screen.getByText('Winter 2026')).toBeInTheDocument();
  });
});
