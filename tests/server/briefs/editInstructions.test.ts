import { createServiceClient } from '@/src/db/service';
import type { AiCompletion, AiCompletionRequest } from '@/src/server/agent/providers/types';
import { editInstructions, InstructionEditError } from '@/src/server/briefs/editInstructions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAgentFixture, type AgentFixture } from '../agent/fixtures';

const TEXT = 'HEADINGS\nClients; Finance\n\nSTYLE\nShort lines. $5 matters.\nShort lines.';

describe('editInstructions', () => {
  const service = createServiceClient();
  let fx: AgentFixture;
  let requests: AiCompletionRequest[];

  beforeAll(async () => {
    fx = await createAgentFixture('Edit instructions');
  });
  beforeEach(() => {
    requests = [];
  });
  afterAll(() => fx.cleanup());

  // Answers each call with the next input; the model is the mocked boundary.
  const ask = (...inputs: object[]) =>
    editInstructions(
      { workspaceId: fx.workspaceId, userId: fx.owner.id },
      { instructions: TEXT, request: 'Change it' },
      () => ({
        complete: async (request): Promise<AiCompletion> => {
          requests.push(structuredClone(request));
          return {
            modelId: 'gpt-6.1-sol',
            stopReason: 'tool_use',
            usage: { inputTokens: 1000, outputTokens: 100 },
            content: [
              {
                type: 'tool_use',
                id: `call-${requests.length}`,
                name: 'edit_instructions',
                input: inputs[requests.length - 1],
              },
            ],
          };
        },
      }),
    );
  const edit = (find: string, replace: string) => ({
    unrelated: false,
    summary: 'Changed.',
    edits: [{ find, replace }],
  });

  it('changes only the text named, and logs the spend', async () => {
    const result = await ask(edit('Clients; Finance', 'Clients; $& Tax'));
    expect(result).toEqual({
      instructions: TEXT.replace('Clients; Finance', () => 'Clients; $& Tax'),
      summary: 'Changed.',
      edits: [{ find: 'Clients; Finance', replace: 'Clients; $& Tax' }],
    });
    const { data } = await service
      .from('agent_logs')
      .select('nature, status')
      .eq('workspace_id', fx.workspaceId)
      .throwOnError();
    expect(data).toEqual([{ nature: 'brief_instructions_edit', status: 'ok' }]);
  });

  it('adds new text at the end', async () => {
    const result = await ask(edit('', 'NEVER MENTION\nPromos'));
    expect(result.instructions).toBe(`${TEXT}\n\nNEVER MENTION\nPromos`);
  });

  it('lets the model correct text that is missing or repeated, once', async () => {
    const result = await ask(edit('Short lines.', 'x'), edit('$5', '$10'));
    expect(result.instructions).toBe(TEXT.replace('$5', () => '$10'));
    expect(JSON.stringify(requests[1].messages)).toContain('2 times');
    await expect(ask(edit('nope', 'x'), edit('nope', 'x'))).rejects.toBeInstanceOf(
      InstructionEditError,
    );
  });

  it('declines anything that is not about the instructions', async () => {
    await expect(ask({ unrelated: true, summary: 'Paris.', edits: [] })).rejects.toThrow(
      'I can only change your brief instructions.',
    );
  });

  it('refuses a result that is too long, and an empty request', async () => {
    const long = edit('', 'x'.repeat(30_000));
    await expect(ask(long, long)).rejects.toThrow('30,000');
    await expect(
      editInstructions(
        { workspaceId: fx.workspaceId, userId: fx.owner.id },
        { instructions: TEXT, request: ' ' },
      ),
    ).rejects.toThrow('Say what to change');
  });

  it('stops before any model call once the spend cap is reached', async () => {
    const { data: plan } = await service
      .from('plans')
      .insert({ name: 'Edit cap plan', ai_spend_cap_usd: 0 })
      .select('id')
      .single()
      .throwOnError();
    await service
      .from('workspace_subscriptions')
      .upsert({ workspace_id: fx.workspaceId, plan_id: plan!.id, status: 'active' })
      .throwOnError();
    await expect(ask(edit('$5', '$6'))).rejects.toThrow('AI limit');
    expect(requests).toEqual([]);
  });
});
