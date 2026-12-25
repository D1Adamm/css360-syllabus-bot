import { describe, expect, it } from 'vitest';
import {
  getCourseIdFromPathname,
} from './courseRoutes';

describe('getCourseIdFromPathname', () => {
  it('extracts a valid courseId from the pathname', () => {
    expect(getCourseIdFromPathname('/course/css360-default/compare')).toBe(
      'css360-default',
    );
    expect(getCourseIdFromPathname('/course/other-course/home')).toBe('other-course');
  });

  it('returns null for non-course or invalid course paths', () => {
    expect(getCourseIdFromPathname('/architecture')).toBeNull();
    expect(getCourseIdFromPathname('/compare')).toBeNull();
    expect(getCourseIdFromPathname('/course/Bad_Id/home')).toBeNull();
    expect(getCourseIdFromPathname('/course/-bad/home')).toBeNull();
  });
});
