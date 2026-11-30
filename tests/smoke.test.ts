import { describe, it, expect } from 'vitest';

describe('auriga', () => {
  it('loads the entry module', async () => {
    await import('../src/index.js');
    expect(true).toBe(true);
  });
});
