import { describe, it, expect } from 'vitest';
import { sizeOf, progressBarValue } from '../../app/lib/download-progress.ts';

describe('download sizes when the server compresses the file', () => {
  it('fills in a finished download’s total from what arrived', () => {
    expect(
      sizeOf({ state: 'completed', receivedBytes: 1512175070, totalBytes: 0 })
        .totalBytes,
    ).toBe(1512175070);
    expect(
      sizeOf({ state: 'progressing', receivedBytes: 900, totalBytes: 0 })
        .totalBytes,
    ).toBe(0);
    expect(
      sizeOf({ state: 'completed', receivedBytes: 10, totalBytes: 10 })
        .totalBytes,
    ).toBe(10);
  });

  it('gives the window an indeterminate bar when any total is unknown', () => {
    expect(progressBarValue([])).toBe(-1);
    expect(
      progressBarValue([
        { state: 'progressing', receivedBytes: 1, totalBytes: 4 },
      ]),
    ).toBe(0.25);
    expect(
      progressBarValue([
        { state: 'progressing', receivedBytes: 1, totalBytes: 4 },
        { state: 'progressing', receivedBytes: 9, totalBytes: 0 },
      ]),
    ).toBe(2);
  });
});
