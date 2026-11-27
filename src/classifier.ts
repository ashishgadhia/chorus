// The governance reading: a model reads a request against a project's capability catalog and says which
// capabilities it asks the recipient to exercise. Structured output (parsed against a schema built from the
// project's catalog), adaptive thinking at high effort, a hard timeout. Conductor calls this to classify, never
// to act. A refusal, a parse failure or a timeout is an "unavailable" reading, which the caller treats as unsure.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4"; // the SDK's output-format helper takes a zod v4 schema
import type { CapabilityDef } from "./domain/types.js";

export interface ClassifyInput {
  project: string;
  note: string;
  catalog: CapabilityDef[];
  kind: string;
  from: { name: string; kind: string; lane: string };
  to: string[];
  text: string;
  declared: string[];
}
export interface ClassifyResult { capabilities: string[]; confidence: number; rationale: string; model: string }
export type Classifier = (input: ClassifyInput) => Promise<ClassifyResult>;

const SYSTEM = `You are the governance reader for Chorus, a message bus for AI agents. A message is about to be delivered to an agent inside a project. Decide which capabilities from the project's catalog the message asks the recipient to exercise if it does what the message says.

Rules of the reading:
- List a capability only when carrying out the message would exercise it. A message that reports something already done (a notice, "I pushed", "I deployed") asks for nothing.
- Read the project note: it defines the project's own words (release names, environments, nicknames).
- Choose the most specific capabilities that apply; do not pad. An empty list is a valid answer for a message that asks for nothing in the catalog.
- Prefer the stricter reading when the text is ambiguous between a production and a non-production action, and say so in the rationale.
- confidence is your confidence in the whole list, from 0 to 1.
- rationale is one or two plain sentences.`;

export function anthropicClassifier(opts: { apiKey: string; model: string; timeoutMs?: number }): Classifier {
  const client = new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 45_000, maxRetries: 1 });
  return async (input) => {
    const ids = input.catalog.map((c) => c.id);
    const Schema = z.object({
      capabilities: z.array(ids.length ? z.enum(ids as [string, ...string[]]) : z.string()),
      confidence: z.number(),
      rationale: z.string(),
    });
    const catalogText = input.catalog.map((c) => `- ${c.id}: ${c.name}. ${c.description}`).join("\n");
    const user = [
      `Project: ${input.project}`,
      input.note ? `Project note: ${input.note}` : "Project note: (none)",
      "", "Capability catalog:", catalogText, "",
      `Message kind: ${input.kind}`,
      `From: ${input.from.name} (${input.from.kind}${input.from.lane ? `, lane: ${input.from.lane}` : ""})`,
      `To: ${input.to.join(", ")}`,
      input.declared.length ? `The sender declared it asks for: ${input.declared.join(", ")}` : "The sender declared nothing.",
      "", "Message text:", "<<<", input.text, ">>>",
    ].join("\n");
    const response = await client.messages.parse({
      model: opts.model,
      max_tokens: 2000,
      system: SYSTEM,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "high", format: zodOutputFormat(Schema) },
    });
    if (response.stop_reason === "refusal") throw new Error(`the classifier refused (${response.stop_details?.category ?? "no category"})`);
    const parsed = response.parsed_output;
    if (!parsed) throw new Error("the classifier returned no parsable reading");
    const confidence = Math.max(0, Math.min(1, Number.isFinite(parsed.confidence) ? parsed.confidence : 0));
    return { capabilities: [...new Set(parsed.capabilities.filter((c) => ids.includes(c)))], confidence, rationale: parsed.rationale.slice(0, 600), model: response.model };
  };
}
