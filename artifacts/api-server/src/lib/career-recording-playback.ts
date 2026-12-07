export class CareerRecordingUnavailable extends Error {
  constructor() {
    super("Career recording is unavailable");
    this.name = "CareerRecordingUnavailable";
  }
}

/**
 * The original career upload endpoint wrote interview-recordings/<candidate>/
 * directly at the bucket root. ObjectStorage uploads use the private prefix.
 * They are different key formats, not interchangeable aliases.
 */
export function careerRecordingObjectKey(
  recordingUrl: string,
  candidateId: string,
  privatePrefix: string,
): string {
  const canonical = recordingUrl.startsWith("/objects/");
  const relative = (canonical ? recordingUrl.slice("/objects/".length) : recordingUrl).replace(
    /^\/+/,
    "",
  );
  if (
    !relative ||
    /^[a-z][a-z0-9+.-]*:/i.test(relative) ||
    /[\\?#]/.test(relative) ||
    Array.from(relative).some((character) => character.charCodeAt(0) < 32) ||
    relative.split("/").some((part) => part === "." || part === "..")
  )
    throw new CareerRecordingUnavailable();

  const prefix = privatePrefix.replace(/^\/+|\/+$/g, "");
  const alreadyPrivate = prefix && relative.startsWith(`${prefix}/`);
  if (!canonical && !alreadyPrivate && relative.startsWith("interview-recordings/")) {
    // This newly supported root-key layout must identify the current candidate.
    // Existing private/canonical pointers retain their profile-owned lookup.
    if (!relative.startsWith(`interview-recordings/${candidateId}/`)) {
      throw new CareerRecordingUnavailable();
    }
    return relative;
  }
  if (alreadyPrivate) return relative;
  return prefix ? `${prefix}/${relative}` : relative;
}

export function careerRecordingErrorStatus(error: unknown): 404 | 503 | 500 {
  const err = error as {
    name?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  if (
    err?.name === "NoSuchBucket" ||
    err?.$metadata?.httpStatusCode === 403 ||
    err?.name === "CredentialsProviderError" ||
    err?.message === "AWS_S3_BUCKET is not set." ||
    err?.message === "AWS_S3_BUCKET is not set"
  )
    return 503;
  if (
    error instanceof CareerRecordingUnavailable ||
    err?.name === "NoSuchKey" ||
    err?.name === "NotFound" ||
    err?.$metadata?.httpStatusCode === 404 ||
    err?.message === "No recording parts found."
  )
    return 404;
  return 500;
}
