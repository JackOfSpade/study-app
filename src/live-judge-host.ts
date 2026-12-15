import type { VerdictCall, VerdictRequest } from "./live-verdict";

/** The live class host's verdict judge: sends the request through `send` (the
 * bridge-client `check-verdict` call, over the same transport and auth as the
 * other AI calls). A failure of any kind (bridge unavailable, timeout, bad
 * reply) never throws: it resolves to null, which the controller's
 * normalizer rejects, so the judge falls back to the tutor's own verdict
 * and the class goes on. */
export function createVerdictJudge(
  send: (payload: VerdictRequest) => Promise<unknown>,
): VerdictCall {
  return async (payload) => {
    try {
      return await send(payload);
    } catch {
      return null;
    }
  };
}
