import type { RequestHandler } from "express";

// Byte limits do not bound validation work: a small JSON array can produce
// thousands of issues. Keep room for bulk ID lists and large scalar PDFs while
// bounding the number of values presented to either installed Zod generation.
export const REQUEST_VALIDATION_BUDGET = Object.freeze({
  depth: 64,
  collectionEntries: 10_000,
  values: 20_000,
});

export function withinValidationBudget(input: unknown): boolean {
  const pending = [{ value: input, depth: 0 }];
  let values = 1;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (depth > REQUEST_VALIDATION_BUDGET.depth) return false;
    if (value === null || typeof value !== "object") continue;
    // Raw audio, signature-checked webhooks and uploaded file bytes are not
    // JSON collections. Their existing byte/route limits remain authoritative.
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) continue;
    if (Array.isArray(value)) {
      if (value.length > REQUEST_VALIDATION_BUDGET.collectionEntries) return false;
      values += value.length;
      if (values > REQUEST_VALIDATION_BUDGET.values) return false;
      for (let index = 0; index < value.length; index++) {
        pending.push({ value: value[index], depth: depth + 1 });
      }
    } else {
      let entries = 0;
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (++entries > REQUEST_VALIDATION_BUDGET.collectionEntries) return false;
        if (++values > REQUEST_VALIDATION_BUDGET.values) return false;
        pending.push({
          value: (value as Record<string, unknown>)[key],
          depth: depth + 1,
        });
      }
    }
  }
  return true;
}

export const requestValidationBudget: RequestHandler = (req, res, next) => {
  if (withinValidationBudget(req.body) && withinValidationBudget(req.query)) {
    next();
    return;
  }
  res.set("Cache-Control", "private, no-store");
  // Preserve partner intake's existing generic oversized-body response.
  if (/^\/api\/(?:partner|partner-review)\/v1\/interview-requests(?:\/|$)/i.test(req.path)) {
    res.status(400).json({
      code: "invalid_request",
      error: "Invalid or oversized request body.",
    });
    return;
  }
  res.status(413).json({
    code: "request_structure_limit_exceeded",
    error: "Request structure exceeds validation limits.",
  });
};
