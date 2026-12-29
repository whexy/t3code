import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

/** Trimmed, non-empty text whose description survives into the tool's JSON schema. */
export const text = (description: string) =>
  Schema.String.annotate({ description }).pipe(Schema.decodeTo(TrimmedNonEmptyString));

/** OpenAI-style clients send null for an optional argument they leave out. */
export const optional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));
