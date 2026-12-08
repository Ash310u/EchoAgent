/**
 * Small client for Groq's chat API that returns JSON in a given shape.
 *
 * The free tier limits tokens per minute, and the limit counts the prompt
 * plus the reply, so waiting is part of normal use: on HTTP 429 the client
 * waits for as long as the server asks and tries again.
 */

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const MODELS_ENDPOINT = "https://api.groq.com/openai/v1/models";
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
const MAX_ATTEMPTS = 8;
const REQUEST_TIMEOUT_MS = 120_000;
/**
 * Waits up to this long by itself. The free tier's daily token allowance is a
 * rolling window, so a long run often only has to wait a few minutes.
 */
const MAX_WAIT_MS = Number(process.env.GROQ_MAX_WAIT_MS ?? 20 * 60_000);

export type JsonRequest<T> = {
  /** Short name of the request, for messages and the schema. */
  name: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  temperature?: number;
  /**
   * How much the model thinks on the first try. Thinking uses up `maxTokens`
   * and can leave nothing for the answer, so later tries use "low".
   */
  effort?: "low" | "medium";
  /**
   * Turn the reply into a result, or throw to have the model try again. The
   * message is sent to the model. `last` is true on the final try, when
   * problems of taste should be accepted.
   */
  accept: (value: unknown, last: boolean) => T;
};

/** Anything that can answer a JSON request; tests use their own. */
export type JsonModel = { json<T>(request: JsonRequest<T>): Promise<T> };

export type GroqOptions = {
  apiKey?: string;
  model?: string;
  log?: (message: string) => void;
  /** Test seams. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

const CONTENT_TRIES = 3;

/** How long to wait after a failed reply. */
export function retryDelayMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter);
  if (retryAfter && Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000) + 500;
  return Math.min(30_000, 2_000 * 2 ** attempt);
}

/** What Groq said about a key: usable, refused, or no answer (offline, Groq down). */
export type GroqKeyCheck = "ok" | "refused" | "unreachable";

/**
 * Ask Groq whether a key works, by listing its models. This costs no tokens,
 * so it is safe to run every time someone saves a key.
 */
export async function checkGroqKey(key: string, fetchImpl: typeof fetch = fetch): Promise<GroqKeyCheck> {
  try {
    const response = await fetchImpl(MODELS_ENDPOINT, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return "ok";
    return response.status === 401 || response.status === 403 ? "refused" : "unreachable";
  } catch {
    return "unreachable";
  }
}

export class GroqClient implements JsonModel {
  private readonly apiKey: string;
  readonly model: string;
  private readonly log: (message: string) => void;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: GroqOptions = {}) {
    const apiKey = options.apiKey ?? process.env.GROQ_API_KEY?.trim();
    if (!apiKey) throw new Error("No Groq key is set. Add one on the Podcasts page, or set GROQ_API_KEY in .env.");
    this.apiKey = apiKey;
    this.model = options.model ?? (process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL);
    this.log = options.log ?? (() => {});
    this.fetch = options.fetch ?? fetch;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async json<T>(request: JsonRequest<T>): Promise<T> {
    let feedback = "";
    for (let attempt = 1; ; attempt += 1) {
      const last = attempt === CONTENT_TRIES;
      try {
        const content = await this.complete(request, feedback, attempt === 1 ? request.effort ?? "low" : "low");
        return request.accept(JSON.parse(content), last);
      } catch (error) {
        if (error instanceof GroqError) throw error;
        const problem = (error as Error).message;
        if (last) throw new Error(`The model could not write a usable ${request.name}: ${problem}`);
        this.log(`  ${request.name}: asking again (${problem})`);
        feedback = `\n\nYour previous answer was rejected: ${problem} Answer again and fix this.`;
      }
    }
  }

  private async complete<T>(request: JsonRequest<T>, feedback: string, effort: "low" | "medium"): Promise<string> {
    const body = JSON.stringify({
      model: this.model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user + feedback },
      ],
      temperature: request.temperature ?? 0.4,
      max_completion_tokens: request.maxTokens,
      // Only the gpt-oss models take an effort level.
      ...(this.model.startsWith("openai/gpt-oss") ? { reasoning_effort: effort } : {}),
      response_format: {
        type: "json_schema",
        json_schema: { name: request.name.replace(/\W+/g, "_"), strict: true, schema: request.schema },
      },
    });

    for (let attempt = 0; ; attempt += 1) {
      const retry = async (reason: string, waitMs: number) => {
        if (attempt + 1 >= MAX_ATTEMPTS) throw new GroqError(`Groq kept failing: ${reason}`);
        this.log(`  Groq: ${reason}, waiting ${Math.ceil(waitMs / 1000)}s`);
        await this.sleep(waitMs);
      };

      let response: Response;
      let text: string;
      try {
        response = await this.fetch(ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        await retry(`connection problem (${(error as Error).message})`, retryDelayMs(null, attempt));
        continue;
      }

      if (response.ok) {
        const choice = (JSON.parse(text) as { choices?: { message?: { content?: string }; finish_reason?: string }[] }).choices?.[0];
        if (choice?.finish_reason === "length") throw new Error("The answer was too long and got cut off. Be briefer.");
        if (!choice?.message?.content) throw new Error("The answer was empty.");
        return choice.message.content;
      }

      const { message, code, failedGeneration } = parseError(text);
      if (response.status === 401) throw new GroqError("Groq refused the API key; it may have expired. Add a new one on the Podcasts page, or update GROQ_API_KEY in .env.");
      if (response.status === 400 && code === "json_validate_failed") {
        // Groq's schema check is stricter than it needs to be and sometimes
        // rejects good JSON. The caller checks the shape itself, so use it.
        if (failedGeneration && isJson(failedGeneration)) return failedGeneration;
        throw new Error("The answer was not valid JSON in the required shape.");
      }
      if (response.status === 429 || response.status >= 500) {
        const wait = retryDelayMs(response.headers.get("retry-after"), attempt);
        if (wait > MAX_WAIT_MS) {
          throw new GroqError(
            `Groq's usage limit is reached; it resets in about ${Math.ceil(wait / 60_000)} minutes. ` +
              "Resume the episode then: finished steps are kept."
          );
        }
        const which = message.match(/\((TPM|TPD|RPM|RPD)\)/)?.[1];
        const label = { TPM: "tokens per minute", TPD: "tokens per day", RPM: "requests per minute", RPD: "requests per day" }[which ?? ""];
        await retry(response.status === 429 ? `rate limit${label ? ` (${label})` : ""}` : `server error ${response.status}`, wait);
        continue;
      }
      throw new GroqError(`Groq error ${response.status}: ${message}`);
    }
  }
}

/** A problem that asking the model again cannot fix. */
export class GroqError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GroqError";
  }
}

type ParsedError = { message: string; code: string; failedGeneration: string };

function parseError(text: string): ParsedError {
  try {
    const { error } = JSON.parse(text) as { error?: { message?: string; code?: string; failed_generation?: string } };
    return { message: error?.message ?? text.slice(0, 300), code: error?.code ?? "", failedGeneration: error?.failed_generation ?? "" };
  } catch {
    return { message: text.slice(0, 300), code: "", failedGeneration: "" };
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
