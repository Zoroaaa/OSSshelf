import { describe, expect, it } from 'vitest';
import { cosineSimilarity, rankToolVectors } from './toolRetriever';

describe('cosineSimilarity', () => {
  it('同向量为 1', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 5);
  });

  it('零向量返回 0', () => {
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
  });

  it('维度不一致返回 0', () => {
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
  });
});

describe('rankToolVectors', () => {
  it('按相似度取 Top-K', () => {
    const result = rankToolVectors(
      [1, 0],
      [
        { name: 'a', vector: [1, 0] },
        { name: 'b', vector: [0, 1] },
        { name: 'c', vector: [0.9, 0.1] },
      ],
      2
    );
    expect([...result.keys()]).toEqual(['a', 'c']);
  });

  it('Top-K 至少为 1', () => {
    const result = rankToolVectors([1, 0], [{ name: 'a', vector: [1, 0] }], 0);
    expect(result.size).toBe(1);
  });
});
