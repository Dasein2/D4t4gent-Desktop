import type { AnalysisReview } from "./analysis-workflow.js";

export const MAX_ANSWER_REFS = 128;

/** The prose contract stays exact. Only the binder can also use separately checked chart cells. */
export function reviewedSources(review?: AnalysisReview) {
  return [...(review?.view_refs ?? []), ...(review?.refs ?? [])];
}

/** Include both input forms when checking a restricted tool call, before the tool resolves them. */
export function requestedEvidence(input: AnalysisReview) {
  return [...reviewedSources(input), ...(input.findings ?? []).map(item => item.value_ref)];
}
