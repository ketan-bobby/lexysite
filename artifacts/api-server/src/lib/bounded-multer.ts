import multer from "multer";

/**
 * Bound multipart field structure before append-field builds nested objects.
 * Byte/file limits alone do not bound the work caused by bracketed field names.
 * Preserve each caller's storage, filters and stricter limits.
 */
export function boundedMulter(options: multer.Options = {}): multer.Multer {
  const limits = options.limits as
    | (NonNullable<multer.Options["limits"]> & {
        fieldNestingDepth?: number;
        fieldArrayIndexLimit?: number;
      })
    | undefined;
  // @types/multer does not yet describe the new Multer 2.5 structure limits.
  const boundedLimits = {
    ...limits,
    fieldNameSize: Math.min(limits?.fieldNameSize ?? 128, 128),
    fields: Math.min(limits?.fields ?? 64, 64),
    fieldNestingDepth: Math.min(limits?.fieldNestingDepth ?? 4, 4),
    fieldArrayIndexLimit: Math.min(limits?.fieldArrayIndexLimit ?? 100, 100),
  };
  return multer({ ...options, limits: boundedLimits });
}
