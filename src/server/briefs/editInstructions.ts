import { logAgentRequest } from '@/src/server/agent/logAgentRequest';
import { AiNotConfiguredError, createAiProvider } from '@/src/server/agent/providers';
import type {
  AiCompletion,
  AiMessage,
  AiProvider,
  AiToolDefinition,
} from '@/src/server/agent/providers/types';
import { costUsd } from '@/src/server/agent/router/tiers';
import { recordAgentSpend, resolveSpendCappedTier } from '@/src/server/billing/spendCaps';
import { MAX_INSTRUCTIONS } from '@/src/server/briefs/settings';

export interface InstructionEdit {
  // Empty when the text was added at the end.
  find: string;
  replace: string;
}
export interface InstructionProposal {
  instructions: string;
  edits: InstructionEdit[];
  summary: string;
}

// A message meant for the owner.
export class InstructionEditError extends Error {}
// A mistake the model can correct if told.
class BadEdit extends Error {}

const MAX_REQUEST = 2000;
const MAX_TOKENS = 12_000;
const ATTEMPTS = 2;

const EDIT_INSTRUCTIONS: AiToolDefinition = {
  name: 'edit_instructions',
  description: 'Submit the edits to the instructions.',
  inputSchema: {
    type: 'object',
    required: ['unrelated', 'summary', 'edits'],
    properties: {
      unrelated: {
        type: 'boolean',
        description: 'true when the request is not about changing these instructions.',
      },
      summary: { type: 'string', description: 'One plain sentence: what changed.' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          required: ['find', 'replace'],
          properties: {
            find: {
              type: 'string',
              description:
                'Text copied exactly from the instructions, long enough to appear only once. Empty to add at the end.',
            },
            replace: { type: 'string', description: 'What goes in its place. Empty to remove it.' },
          },
        },
      },
    },
  },
};

const SYSTEM = [
  'You edit the instructions an assistant follows when it writes the owner’s Morning brief, Midday digest and EOD digest. Call edit_instructions once.',
  'Make only the change the owner asks for, with the smallest edits that do it, and leave everything else exactly as it is. Match the style of the text around it. If a rule in one place contradicts the change, edit that too.',
  'You have no other job and no other information. If the request is not about changing these instructions, set unrelated to true and make no edits.',
].join('\n\n');

function applyEdits(text: string, edits: InstructionEdit[]): string {
  let result = text;
  for (const { find, replace } of edits) {
    if (!find) {
      result = [result.trimEnd(), replace].filter(Boolean).join('\n\n');
      continue;
    }
    const parts = result.split(find);
    if (parts.length !== 2) {
      throw new BadEdit(
        `This text appears ${parts.length - 1} times, not once: ${JSON.stringify(find)}`,
      );
    }
    result = parts.join(replace);
  }
  if (result.length > MAX_INSTRUCTIONS) {
    throw new BadEdit(
      `The instructions would pass ${MAX_INSTRUCTIONS.toLocaleString('en-US')} characters.`,
    );
  }
  return result;
}

function readProposal(completion: AiCompletion, text: string): InstructionProposal {
  const call = completion.content.find((block) => block.type === 'tool_use');
  const input = (call?.input ?? {}) as Record<string, unknown>;
  if (completion.stopReason === 'max_tokens' || !Array.isArray(input.edits)) {
    throw new BadEdit('No complete list of edits was submitted.');
  }
  if (input.unrelated === true) {
    throw new InstructionEditError('I can only change your brief instructions.');
  }
  const edits = input.edits.map((edit): InstructionEdit => {
    if (typeof edit?.find !== 'string' || typeof edit?.replace !== 'string') {
      throw new BadEdit('Each edit needs a find and a replace text.');
    }
    return { find: edit.find, replace: edit.replace };
  });
  return {
    instructions: applyEdits(text, edits),
    edits,
    summary: typeof input.summary === 'string' ? input.summary.trim().slice(0, 300) : '',
  };
}

// Proposes a change to the owner's brief instructions. It reads nothing but
// that text and the request, and saves nothing. The model names what to
// replace and code does it, so the rest of the text can't drift.
export async function editInstructions(
  { workspaceId, userId }: { workspaceId: string; userId: string },
  { instructions, request }: { instructions: string; request: string },
  provider: () => AiProvider = createAiProvider,
): Promise<InstructionProposal> {
  if (!request.trim()) throw new InstructionEditError('Say what to change.');
  if (request.length > MAX_REQUEST || instructions.length > MAX_INSTRUCTIONS) {
    throw new InstructionEditError('That is too long. Shorten it and try again.');
  }
  const tier = await resolveSpendCappedTier(workspaceId, 'standard');
  if (tier === null) {
    throw new InstructionEditError('Your workspace has reached its AI limit for this month.');
  }
  let model: AiProvider;
  try {
    model = provider();
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      throw new InstructionEditError('AI is not set up here yet.');
    }
    throw err;
  }

  const messages: AiMessage[] = [
    { role: 'user', content: JSON.stringify({ instructions, request: request.trim() }) },
  ];
  let problem = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const completion = await model.complete({
      tier,
      system: SYSTEM,
      maxTokens: MAX_TOKENS,
      tools: [EDIT_INSTRUCTIONS],
      toolChoice: { name: EDIT_INSTRUCTIONS.name },
      messages,
    });
    let proposal: InstructionProposal | null = null;
    let failure: unknown;
    try {
      proposal = readProposal(completion, instructions);
    } catch (err) {
      failure = err;
    }
    // The tokens are spent whether or not the edit is usable.
    const cost = costUsd(completion.modelId, completion.usage);
    await logAgentRequest({
      workspaceId,
      userId,
      nature: 'brief_instructions_edit',
      priority: 'interactive',
      modelTier: tier,
      modelId: completion.modelId,
      inputTokens: completion.usage.inputTokens,
      outputTokens: completion.usage.outputTokens,
      costUsd: cost,
      sourceIds: {},
      status: failure instanceof BadEdit ? 'error' : 'ok',
    });
    if (cost > 0) await recordAgentSpend(workspaceId, cost);
    if (proposal) return proposal;
    if (!(failure instanceof BadEdit)) throw failure;

    problem = failure.message;
    const call = completion.content.find((block) => block.type === 'tool_use');
    if (!call) break;
    messages.push(
      { role: 'assistant', content: completion.content },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            toolUseId: call.id,
            content: `${problem} Nothing was changed. Submit the whole list of edits again.`,
            isError: true,
          },
        ],
      },
    );
  }
  console.error('[briefs] instruction edit failed', problem);
  throw new InstructionEditError(
    problem.startsWith('The instructions would pass')
      ? problem
      : 'The AI couldn’t make that change. Try saying it another way.',
  );
}
