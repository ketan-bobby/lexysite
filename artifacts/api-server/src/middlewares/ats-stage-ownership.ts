import type { ErrorRequestHandler } from "express";
import { atsStageOwnershipConflict } from "../lib/ats-stage-owner";

/** Expected policy refusals must remain visible as conflicts, not server failures. */
export const atsStageOwnershipErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  const conflict = atsStageOwnershipConflict(error);
  if (!conflict || res.headersSent) {
    next(error);
    return;
  }
  res.status(conflict.status).json({ error: conflict.message, code: conflict.code });
};
