import { greenhouseControlledOfferAssembly } from "./ats-connectors/greenhouse-offer-assembly";
import {
  greenhouseOfferWorkspace,
  type GreenhouseOfferEvidence,
} from "./greenhouse-offer-workspace";

type AssemblyOptions = Parameters<typeof greenhouseControlledOfferAssembly>[0];
type WorkspaceOptions = NonNullable<Parameters<typeof greenhouseOfferWorkspace>[0]>;

/** Only deployment-owned services may supply these readers, never HTTP request data. */
export interface GreenhouseOfferServerBindings {
  readCustody: AssemblyOptions["readCustody"];
  readEmployerReview: AssemblyOptions["readEmployerReview"];
  evidence: GreenhouseOfferEvidence;
  fetcher: typeof fetch;
  database?: WorkspaceOptions["database"];
}

/**
 * Explicit composition only: no environment lookup, global installation, provider
 * call, or implicit activation. Existing unavailable workspaces stay unavailable.
 * Reader results are checked by the canonical assembly on each operation.
 */
export function configuredGreenhouseOfferWorkspace(bindings: GreenhouseOfferServerBindings) {
  if (
    !bindings ||
    typeof bindings.readCustody !== "function" ||
    typeof bindings.readEmployerReview !== "function" ||
    typeof bindings.evidence?.resolve !== "function" ||
    typeof bindings.fetcher !== "function"
  ) {
    // Deliberately do not interpolate configuration or reader values.
    throw new Error("Complete server-owned Greenhouse offer bindings are required.");
  }

  // Capture methods now, including their receivers. Mutating the supplied
  // container later must not silently replace the authority readers.
  const readCustody = bindings.readCustody.bind(bindings);
  const readEmployerReview = bindings.readEmployerReview.bind(bindings);
  const resolve = bindings.evidence.resolve.bind(bindings.evidence);
  const controlled = greenhouseControlledOfferAssembly({
    readCustody,
    readEmployerReview,
    fetcher: bindings.fetcher,
  });
  return greenhouseOfferWorkspace({
    database: bindings.database,
    evidence: Object.freeze({ resolve }),
    controlled,
  });
}
