import { describe, expect, it } from 'vitest';
import { toGeminiContents } from '../llm/gemini.js';

describe('Gemini tool history conversion', () => {
  it('preserves thought signatures and function response ids', () => {
    const contents = toGeminiContents([
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_call',
            id: 'call-1',
            name: 'ls',
            input: { path: '/tmp' },
            thoughtSignature: 'opaque-signature',
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            toolCallId: 'call-1',
            name: 'ls',
            content: 'file.txt',
            isError: false,
          },
        ],
      },
    ]);

    expect(contents[0]?.parts[0]).toEqual({
      functionCall: {
        id: 'call-1',
        name: 'ls',
        args: { path: '/tmp' },
      },
      thoughtSignature: 'opaque-signature',
    });

    expect(contents[1]?.parts[0]).toEqual({
      functionResponse: {
        id: 'call-1',
        name: 'ls',
        response: { output: 'file.txt' },
      },
    });
  });
});
