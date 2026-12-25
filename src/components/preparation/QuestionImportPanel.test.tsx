/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

const importSeedFile = vi.fn();

vi.mock('../../lib/classroomPreparation', () => ({
  importSeedFile: (...args: unknown[]) => importSeedFile(...args),
}));

import { QuestionImportPanel } from './QuestionImportPanel';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function choose(text: string) {
  const input = screen.getByLabelText('Choose a JSON file of questions to import');
  const file = new File([text], 'questions.json', { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
}

describe('QuestionImportPanel', () => {
  it('sends the file text and reports what was added', async () => {
    importSeedFile.mockResolvedValue({ inserted: 3, skipped: 1, failed: 0, approvedCourseSeeds: 9 });
    const onImported = vi.fn();
    render(<QuestionImportPanel courseId="css-360-winter-2026-a7rp" onImported={onImported} />);

    choose('[{"question":"Q?","answer":"A."}]');

    expect(await screen.findByText(/3 questions added, 1 already in the course/)).toBeInTheDocument();
    expect(importSeedFile).toHaveBeenCalledWith('css-360-winter-2026-a7rp', '[{"question":"Q?","answer":"A."}]');
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('shows the problem when the file is refused', async () => {
    importSeedFile.mockRejectedValue(new Error("Nothing was imported. Seed 1: 'answer' is missing or empty."));
    const onImported = vi.fn();
    render(<QuestionImportPanel courseId="css-360-winter-2026-a7rp" onImported={onImported} />);

    choose('[{"question":"Q?"}]');

    expect(await screen.findByText(/'answer' is missing/)).toBeInTheDocument();
    expect(onImported).not.toHaveBeenCalled();
  });
});
