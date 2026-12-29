import { z } from "zod";
import type { FindingInput, Severity } from "../core/types.ts";
import { truncate } from "./engine.ts";

const message = z.object({ text: z.string().default("") }).partial();
const sarifSchema = z.object({
  runs: z.array(
    z.object({
      tool: z.object({
        driver: z.object({
          name: z.string(),
          rules: z
            .array(
              z.looseObject({
                id: z.string(),
                shortDescription: message.optional(),
                help: message.optional(),
                helpUri: z.string().optional(),
                properties: z.looseObject({}).optional(),
              }),
            )
            .default([]),
        }),
      }),
      results: z
        .array(
          z.object({
            ruleId: z.string().optional(),
            level: z.string().default("warning"),
            message,
            properties: z.looseObject({}).optional(),
            locations: z
              .array(
                z.object({
                  physicalLocation: z
                    .object({
                      artifactLocation: z.object({ uri: z.string().optional() }).optional(),
                      region: z.object({ startLine: z.number().optional() }).optional(),
                    })
                    .optional(),
                }),
              )
              .default([]),
          }),
        )
        .default([]),
    }),
  ),
});

const LEVELS: Record<string, Severity> = { error: "high", warning: "medium", note: "low", none: "info" };

/** SARIF é o formato comum de ferramentas de segurança: Shannon, CodeQL, Snyk e outras. */
export function parseSarif(json: unknown): { tool: string; findings: FindingInput[] }[] {
  return sarifSchema.parse(json).runs.map(({ tool: { driver }, results }) => ({
    tool: driver.name,
    findings: results.map((r) => {
      const rule = driver.rules.find((x) => x.id === r.ruleId);
      const score = Number(r.properties?.["security-severity"] ?? rule?.properties?.["security-severity"] ?? Number.NaN);
      const severity: Severity = Number.isNaN(score)
        ? (LEVELS[r.level] ?? "medium")
        : score >= 9
          ? "critical"
          : score >= 7
            ? "high"
            : score >= 4
              ? "medium"
              : "low";
      const place = r.locations[0]?.physicalLocation;
      const uri = place?.artifactLocation?.uri;
      const web = uri && /^https?:/.test(uri);
      return {
        layer: web ? "dast" : "sast",
        severity,
        rule: r.ruleId ?? "sem-regra",
        title: truncate(rule?.shortDescription?.text || r.message.text?.split("\n")[0] || r.ruleId || "Achado externo", 160),
        description: truncate(r.message.text ?? "", 1000),
        remediation: rule?.help?.text ? truncate(rule.help.text, 600) : undefined,
        file: web ? undefined : uri,
        url: web ? uri : undefined,
        line: place?.region?.startLine,
        references: rule?.helpUri ? [rule.helpUri] : undefined,
      };
    }),
  }));
}
