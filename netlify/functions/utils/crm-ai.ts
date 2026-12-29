import { askPrivately } from "./private-ai.mjs";

type Enrichment = {
  displayName: string | null;
  company: string | null;
  relationshipSummary: string;
  actionItems: string[];
};

export async function enrichCrmInteraction(input: {
  email: string;
  subject: string;
  excerpt: string;
  direction: string;
}): Promise<Enrichment | null> {
  if (process.env.CRM_AI_ENRICHMENT === "false") return null;
  try {
    return (await askPrivately({
      name: "crm_enrichment",
      instructions:
        "Extract concise CRM relationship context. Never infer marketing consent. Return JSON only with displayName, company, relationshipSummary, and actionItems.",
      input,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          displayName: { type: ["string", "null"] },
          company: { type: ["string", "null"] },
          relationshipSummary: { type: "string" },
          actionItems: { type: "array", items: { type: "string" } },
        },
        required: ["displayName", "company", "relationshipSummary", "actionItems"],
      },
    })) as Enrichment;
  } catch (error) {
    console.warn("[crm-ai] enrichment unavailable", (error as Error).message);
    return null;
  }
}
