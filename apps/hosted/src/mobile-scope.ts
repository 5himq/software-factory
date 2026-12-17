import { AsyncLocalStorage } from "node:async_hooks";
import {
  API_ROUTES,
  type DiffLineComment,
  isBoundedText,
  isClosedArray,
  isPlainClosedRecord,
  parseDiffLineComments,
  type RunActionRequest,
} from "@agentrail/contracts";
import { body, fail, type Role } from "./model.ts";

// Shared by the credential allowlist and the workspace role gate. Unmounted
// capabilities still go through the server's normal unavailable-route response.
export function factoryWrite(method: string, path: string) {
  if (method === "DELETE") {
    if (/^\/api\/v0\/runs\/r_[a-zA-Z0-9]{1,40}\/previews\/[\w.:-]+$/.test(path)) return "preview";
    return;
  }
  if (method !== "POST") return;
  if (path === API_ROUTES.workItems || path === API_ROUTES.estimate) return "work";
  if (path === API_ROUTES.resourcesPrune) return "prune";
  if (path === API_ROUTES.context || /^\/api\/v0\/context\/[\w.:-]+$/.test(path)) return "context";
  const route =
    /^\/api\/v0\/runs\/r_[a-zA-Z0-9]{1,40}\/(actions|previews|session\/control(?:\/(?:commands|heartbeat|release))?)$/.exec(
      path,
    )?.[1];
  if (route === "actions") return "action";
  if (route === "previews") return "preview";
  if (route) return "control";
}

type Attachment = NonNullable<Extract<RunActionRequest, { kind: "guide" }>["attachments"]>[number];
function isAttachment(input: unknown): input is Attachment {
  if (!isPlainClosedRecord(input, ["mediaType", "dataBase64"], ["label"])) return false;
  const { mediaType, dataBase64, label } = input;
  return (
    typeof mediaType === "string" &&
    ["image/png", "image/jpeg", "image/webp", "text/markdown"].includes(mediaType) &&
    (label === undefined || isBoundedText(label, 256)) &&
    isBoundedText(dataBase64, 65536) &&
    Buffer.from(dataBase64, "base64").toString("base64") === dataBase64
  );
}

type Feedback = { diffComments?: DiffLineComment[]; attachments?: Attachment[] };
// The shared server's action parser and the event schemas are closed. Keep
// validated additions request-local while it parses the original action.
export const actionContext = new AsyncLocalStorage<{
  feedback?: Feedback;
  viewed?: readonly string[] | undefined;
}>();

function extractFeedback(action: Record<string, unknown>) {
  if (action.kind !== "guide" && action.kind !== "decide") return;
  const feedback: Feedback = {};
  if ("diffComments" in action) {
    const comments = parseDiffLineComments(action.diffComments);
    if (!comments) fail(400, "Invalid diff comments");
    feedback.diffComments = comments;
    delete action.diffComments;
  }
  if ("attachments" in action) {
    if (!isClosedArray(action.attachments, 8, isAttachment)) fail(400, "Invalid attachments");
    feedback.attachments = action.attachments;
    delete action.attachments;
  }
  if (Object.keys(feedback).length) return feedback;
}

export async function authorizeWrite(req: Request, path: string, role: Role, mobile: boolean) {
  const route = factoryWrite(req.method, path);
  const config =
    !mobile &&
    req.method === "POST" &&
    (path === API_ROUTES.configValidate || path === API_ROUTES.configTestFilter);
  if (
    (!route && !config) ||
    role === "viewer" ||
    (role === "reviewer" && route !== "action") ||
    (route === "prune" && role !== "owner" && role !== "admin") ||
    (!mobile && !config && route !== "action" && route !== "work")
  )
    fail(403, "Workspace role cannot perform this action");
  const key = req.headers.get("idempotency-key");
  if (mobile && req.method === "POST" && (!key || !/^[!-~]{1,512}$/.test(key)))
    fail(400, "Idempotency-Key required");
  if (
    route !== "action" &&
    !(mobile && req.method === "POST" && (route === "preview" || route === "control"))
  )
    return { req };
  // Actions can carry up to 8 base64 attachments (64 KiB each) plus inline diff comments.
  const input = await body(req, route === "action" ? 768 * 1024 : 65536);
  if (role === "reviewer" && input.kind !== "decide")
    fail(403, "Reviewer can only decide approvals");
  if (mobile && route !== "action" && "key" in input && input.key !== key)
    fail(400, "Body key must match Idempotency-Key");
  if (mobile && route === "action") delete input.channel;
  const feedback = route === "action" ? extractFeedback(input) : undefined;
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return {
    req: new Request(req.url, {
      method: req.method,
      headers,
      body: JSON.stringify(input),
      signal: req.signal,
    }),
    ...(feedback && { feedback }),
  };
}
