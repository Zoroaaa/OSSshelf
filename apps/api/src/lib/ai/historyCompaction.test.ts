import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';
import { splitMessagesByBudget } from './historyCompaction';

const estimate = { charsPerToken: 4, cjkTokensPerChar: 0.67 };

function message(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] } as UIMessage;
}

describe('splitMessagesByBudget', () => {
  it('预算充足时不丢弃', () => {
    const messages = [message('1', 'hello'), message('2', 'world')];
    const result = splitMessagesByBudget(messages, 10_000, 1, estimate);
    expect(result.dropped).toEqual([]);
    expect(result.kept).toHaveLength(2);
  });

  it('超预算时丢弃最旧消息并返回 dropped', () => {
    const messages = [
      message('1', 'a'.repeat(1_000)),
      message('2', 'b'.repeat(1_000)),
      message('3', 'c'.repeat(1_000)),
    ];
    const result = splitMessagesByBudget(messages, 300, 1, estimate);
    expect(result.kept.map((item) => item.id)).toEqual(['3']);
    expect(result.dropped.map((item) => item.id)).toEqual(['1', '2']);
  });

  it('至少保留 minKeepMessages 条', () => {
    const messages = [message('1', 'a'.repeat(1_000)), message('2', 'b'.repeat(1_000))];
    const result = splitMessagesByBudget(messages, 1, 2, estimate);
    expect(result.kept).toHaveLength(2);
    expect(result.dropped).toHaveLength(0);
  });
});
