import {
  type MobileLiveActivityRegistrationRequest,
  type MobilePushEnvironment,
  type OpaqueMobilePushPayload,
  parseOpaqueMobilePushPayload,
} from "@agentrail/contracts";
import type { DeliveryResult, Notifier } from "./contract.ts";
import type { MobileDeviceToken, MobileDeviceTokenStore } from "./device-tokens.ts";

export type MobilePushResult = DeliveryResult & { pruneToken?: boolean };
export interface LiveActivityDriver {
  send(
    activity: Pick<MobileLiveActivityRegistrationRequest, "pushToken" | "environment">,
    input: {
      event: "update" | "end";
      state: Record<string, unknown>;
      /** Unix seconds. Defaults to the provider clock. */
      timestamp?: number;
      dismissalDate?: number;
    },
    signal?: AbortSignal,
  ): Promise<MobilePushResult>;
}

export interface MobilePushDriver {
  send(
    device: MobileDeviceToken,
    payload: OpaqueMobilePushPayload,
    signal?: AbortSignal,
  ): Promise<MobilePushResult>;
}

export function createMobilePushNotifier(options: {
  tokens: MobileDeviceTokenStore;
  apns?: MobilePushDriver;
  fcm?: MobilePushDriver;
  allowedEnvironments?: readonly MobilePushEnvironment[];
}): Notifier {
  return {
    channel: "mobile_push",
    guarantee: "at_least_once",
    async deliver({ userId, workspaceId, runId, approvalId, kind }, signal) {
      const payload = parseOpaqueMobilePushPayload({
        v: 1,
        workspaceId,
        runId,
        kind,
        ...(approvalId === undefined ? {} : { approvalId }),
      });
      if (!payload)
        return { ok: false, error: { code: "invalid_mobile_payload" }, retryable: false };
      let devices: readonly MobileDeviceToken[];
      try {
        devices = options.tokens.listForUser(userId, payload.workspaceId);
      } catch {
        return { ok: false, error: { code: "push_store" }, retryable: true };
      }
      const results = await Promise.all(
        devices
          .filter(
            (device) =>
              !options.allowedEnvironments ||
              options.allowedEnvironments.includes(device.environment),
          )
          .map(async (device): Promise<DeliveryResult> => {
            const driver = device.platform === "ios" ? options.apns : options.fcm;
            if (!driver)
              return { ok: false, error: { code: "push_configuration" }, retryable: false };
            let result: MobilePushResult;
            try {
              result = await driver.send(device, payload, signal);
            } catch {
              return { ok: false, error: { code: "push_transport" }, retryable: !signal?.aborted };
            }
            if (!result.ok && result.pruneToken === true) {
              try {
                options.tokens.removeByToken(
                  device.platform,
                  device.environment,
                  device.token,
                  device.registrationId,
                );
              } catch {
                return { ok: false, error: { code: "push_store" }, retryable: true };
              }
            }
            return result;
          }),
      );
      if (results.some((result) => result.ok)) return { ok: true };
      return results.find((result) => !result.ok && result.retryable) ?? results[0] ?? { ok: true };
    },
  };
}
