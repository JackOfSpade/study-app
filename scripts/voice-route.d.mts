import type { IncomingMessage, ServerResponse } from "node:http";
import type { ElevenVoice } from "./lib/eleven-voice.mjs";

export function createVoiceRoute(options?: { voice?: ElevenVoice }): {
  route(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
};
