import Anthropic from '@anthropic-ai/sdk';
import type { Logger } from '@agent-os-core/shared';

const TITLE_SYSTEM_PROMPT =
  'Generate a short, descriptive title (3-7 words) for a conversation that starts with the ' +
  'following exchange. Return ONLY the title text — no quotes, no punctuation at the end, no prefixes.';

export type TitleTextGenerator = (prompt: string, systemPrompt: string) => Promise<string>;

export interface TitleGeneratorOptions {
  anthropicKey?: string;
  generateText?: TitleTextGenerator;
}

function cleanTitle(raw: string): string | null {
  const cleaned = raw.replace(/^["']|["']$/g, '').replace(/^title:\s*/i, '').trim();
  if (!cleaned) return null;
  return cleaned.length > 80 ? cleaned.slice(0, 77) + '...' : cleaned;
}

/** Generate a conversation title from the first user+assistant exchange. */
async function generateTitle(
  options: TitleGeneratorOptions,
  userMessage: string,
  assistantResponse: string,
  logger: Logger,
): Promise<string | null> {
  try {
    const userSnippet = userMessage.slice(0, 500);
    const assistantSnippet = assistantResponse.slice(0, 500);
    const prompt = `User: ${userSnippet}\n\nAssistant: ${assistantSnippet}`;

    if (options.generateText) {
      return cleanTitle(await options.generateText(prompt, TITLE_SYSTEM_PROMPT));
    }

    if (!options.anthropicKey) return null;
    const client = new Anthropic({ apiKey: options.anthropicKey });

    const msg = await client.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 64,
      system: TITLE_SYSTEM_PROMPT,
      messages: [
        { role: 'user', content: prompt },
      ],
    });

    const raw = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : '';
    return cleanTitle(raw);
  } catch (err: unknown) {
    logger.warn({ err }, 'Auto title generation failed');
    return null;
  }
}

export interface TitleStore {
  setTitle(conversationId: string, title: string): void;
  getTitle(conversationId: string): string | null;
}

/**
 * Fire-and-forget: generate a title after the first 1-2 exchanges.
 * Only runs when no title is already set.
 */
export function maybeAutoTitle(
  store: TitleStore,
  conversationId: string,
  userMessage: string,
  assistantResponse: string,
  messageCount: number,
  logger: Logger,
  options: TitleGeneratorOptions = {},
): void {
  if (!userMessage || !assistantResponse) return;
  if (messageCount > 4) return; // only on first ~2 exchanges
  if (!options.generateText && !options.anthropicKey) return;

  const existing = store.getTitle(conversationId);
  if (existing) return;

  // Fire async — do not await
  generateTitle(options, userMessage, assistantResponse, logger)
    .then((title) => {
      if (title) {
        store.setTitle(conversationId, title);
        logger.debug({ conversationId, title }, 'Auto-generated conversation title');
      }
    })
    .catch(() => {
      // swallow — title generation is best-effort
    });
}
