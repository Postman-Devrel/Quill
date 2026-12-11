/**
 * Slack attribution in traces.
 *
 * In a channel, MastraAdapter makes the conversation (channel + thread ts) the
 * memory resource so the whole thread shares memory. The Astro collector reads
 * the trace user from mastra.metadata.userId, falling back to resourceId, so
 * adapter versions that don't set userId file every channel turn under the
 * conversation ID. @astropods/adapter-mastra >= 0.10.2 sets userId.
 *
 * Run: bun test agent/trace-user.test.ts
 */
import { describe, expect, test } from 'bun:test';
import { Agent } from '@mastra/core/agent';
import { createMockModel } from '@mastra/core/test-utils/llm-mock';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { MastraAdapter } from '@astropods/adapter-mastra';

const CONVERSATION = 'C0C5TA1DH5F-1796927002.485759';

// A hooks object that accepts every callback; `then` must be undefined so awaiting it doesn't hang.
const noopHooks = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : () => undefined) });

async function recordStreamOptions() {
  const agent = new Agent({
    id: 'quill-test',
    name: 'Quill',
    instructions: 'Reply briefly.',
    model: createMockModel({ mockText: 'ok' }),
    memory: new Memory({ storage: new LibSQLStore({ id: 'trace-user-test', url: ':memory:' }) }),
  });

  const recorded: Array<Record<string, any>> = [];
  const realStream = agent.stream.bind(agent) as (...a: any[]) => Promise<unknown>;
  (agent as any).stream = (messages: unknown, options: Record<string, any>) => {
    recorded.push(options);
    return realStream(messages, options);
  };

  const adapter = new MastraAdapter(agent);
  const turn = (userId: string, eventKind: string, conversationId = CONVERSATION) =>
    adapter.stream('hello', noopHooks as any, {
      conversationId,
      userId,
      platformContext: { eventKind },
    } as any);
  return { recorded, turn };
}

describe('Slack user attribution in traces', () => {
  test('channel thread turns are attributed to the asker, memory stays on the conversation', async () => {
    const { recorded, turn } = await recordStreamOptions();

    await turn('U0ASKER1', 'EVENT_KIND_APP_MENTION');
    await turn('U0ASKER2', 'EVENT_KIND_THREAD_REPLY');

    expect(recorded).toHaveLength(2);
    expect(recorded.map((o) => o.tracingOptions.metadata.userId)).toEqual(['U0ASKER1', 'U0ASKER2']);
    expect(recorded.map((o) => o.tracingOptions.metadata['langfuse.user.id'])).toEqual(['U0ASKER1', 'U0ASKER2']);
    for (const o of recorded) {
      expect(o.memory).toEqual({ thread: CONVERSATION, resource: CONVERSATION });
      expect(o.tracingOptions.metadata['langfuse.session.id']).toBe(CONVERSATION);
    }
  });

  test('DM turns use the asker as both trace user and memory resource', async () => {
    const { recorded, turn } = await recordStreamOptions();

    await turn('U0ASKER1', 'EVENT_KIND_DM', 'D0DM00001');

    expect(recorded).toHaveLength(1);
    expect(recorded[0].tracingOptions.metadata.userId).toBe('U0ASKER1');
    expect(recorded[0].memory).toEqual({ thread: 'D0DM00001', resource: 'U0ASKER1' });
    expect(recorded[0].tracingOptions.metadata['langfuse.session.id']).toBe('D0DM00001');
  });
});
