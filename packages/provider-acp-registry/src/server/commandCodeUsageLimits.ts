/**
 * Command Code subscription usage limits: the signed-in account's 5-hour and
 * weekly rate-limit windows and the plan's monthly credit pool, read from the
 * Command Code API with the CLI login credential.
 *
 * @module provider-acp-registry/server/usageLimits
 */

import type { ServerProviderUsageWindow, ServerProviderUsageLimits } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";

const CommandCodeCredentials = Schema.Struct({
  apiKey: Schema.optional(Schema.String),
  userId: Schema.optional(Schema.String),
});
const decodeCredentials = Schema.decodeEffect(Schema.fromJsonString(CommandCodeCredentials));

const CommandCodeCreditsResponse = Schema.Struct({
  credits: Schema.optional(
    Schema.Struct({
      monthlyCredits: Schema.optional(Schema.Number),
      purchasedCredits: Schema.optional(Schema.Number),
      freeCredits: Schema.optional(Schema.Number),
    }),
  ),
  windowLimits: Schema.optional(
    Schema.Struct({
      fiveHour: Schema.optional(
        Schema.Struct({
          used: Schema.optional(Schema.Number),
          cap: Schema.optional(Schema.Number),
          resetAt: Schema.optional(Schema.Number),
        }),
      ),
      weekly: Schema.optional(
        Schema.Struct({
          used: Schema.optional(Schema.Number),
          cap: Schema.optional(Schema.Number),
          resetAt: Schema.optional(Schema.Number),
        }),
      ),
    }),
  ),
});

const CommandCodeSubscriptionsResponse = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      status: Schema.optional(Schema.String),
      planId: Schema.optional(Schema.String),
      currentPeriodEnd: Schema.optional(Schema.String),
    }),
  ),
});

/** Monthly credit allowances by plan, as the CLI prices them. */
const PLAN_MONTHLY_CREDITS: Readonly<Record<string, number>> = {
  "individual-go": 10,
  "individual-go-v1": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};

/**
 * The Command Code login credential: `COMMAND_CODE_API_KEY`, or the CLI's
 * `apiKey` and account id in `~/.commandcode/auth.json`.
 */
const readCommandCodeCredential = Effect.fn("readCommandCodeCredential")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const fromEnvironment = environment.COMMAND_CODE_API_KEY?.trim();
  if (fromEnvironment) {
    return {
      apiKey: fromEnvironment,
      userId: environment.COMMAND_CODE_USER_ID?.trim() || undefined,
    };
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const home = homeDirectory || environment.HOME || environment.USERPROFILE || "";
  const commandCodeHome = expandHomePath(
    environment.COMMAND_CODE_HOME?.trim() || path.join(home, ".commandcode"),
    home,
  );
  const contents = yield* fs.readFileString(path.join(commandCodeHome, "auth.json")).pipe(
    // An unreadable credentials file is a missing sign-in, not a failed probe.
    Effect.catchTags({
      PlatformError: () => Effect.succeed(""),
    }),
  );
  const credentials = yield* Effect.option(decodeCredentials(contents || "{}"));
  const credential = Option.getOrUndefined(credentials);
  return {
    apiKey: credential?.apiKey?.trim() || undefined,
    userId: credential?.userId?.trim() || undefined,
  };
});

function windowFromQuota(input: {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly used: number | undefined;
  readonly cap: number | undefined;
  readonly resetAt: number | undefined;
}): ServerProviderUsageWindow | null {
  if (input.cap === undefined || input.cap <= 0 || input.used === undefined) return null;
  const resetsAt =
    input.resetAt !== undefined && input.resetAt > 0 && Number.isFinite(input.resetAt)
      ? DateTime.formatIso(DateTime.makeUnsafe(input.resetAt))
      : undefined;
  return {
    id: input.id,
    kind: input.kind,
    label: input.label,
    usedPercent: clampPercent((input.used / input.cap) * 100),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

/**
 * Reads the signed-in Command Code account's usage limits once.
 */
export const readCommandCodeAccount = Effect.fn("readCommandCodeAccount")(function* (
  environment: NodeJS.ProcessEnv = process.env,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const probeFailed = makeUnavailableUsageLimits({
    checkedAt,
    reason: "probeFailed",
    message: "Command Code could not read usage limits.",
  });
  const unsupported = makeUnavailableUsageLimits({
    checkedAt,
    reason: "unsupported",
    message: "Sign in to Command Code to report its subscription limits.",
  });
  const credential = yield* readCommandCodeCredential(environment);
  if (!credential.apiKey) return { userId: undefined, usageLimits: unsupported };
  const userId = credential.userId;
  const apiKey = credential.apiKey;

  const windows = yield* Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const auth = HttpClientRequest.bearerToken(apiKey);
    const credits = yield* client.execute(
      HttpClientRequest.get("https://api.commandcode.ai/alpha/billing/credits").pipe(auth),
    );
    const creditsBody = yield* HttpClientResponse.schemaBodyJson(CommandCodeCreditsResponse)(
      yield* HttpClientResponse.filterStatusOk(credits),
    );
    const fiveHour = windowFromQuota({
      id: "five_hour",
      kind: "session",
      label: "5-hour",
      used: creditsBody.windowLimits?.fiveHour?.used,
      cap: creditsBody.windowLimits?.fiveHour?.cap,
      resetAt: creditsBody.windowLimits?.fiveHour?.resetAt,
    });
    const weekly = windowFromQuota({
      id: "weekly",
      kind: "weekly",
      label: "Weekly",
      used: creditsBody.windowLimits?.weekly?.used,
      cap: creditsBody.windowLimits?.weekly?.cap,
      resetAt: creditsBody.windowLimits?.weekly?.resetAt,
    });

    // The monthly pool is the plan's credit allowance; remaining credits come
    // with the quota read, the plan id and period come from the subscription read.
    const monthly = yield* Effect.gen(function* () {
      const subscriptions = yield* client.execute(
        HttpClientRequest.get("https://api.commandcode.ai/alpha/billing/subscriptions").pipe(auth),
      );
      const subscriptionsBody = yield* HttpClientResponse.schemaBodyJson(
        CommandCodeSubscriptionsResponse,
      )(yield* HttpClientResponse.filterStatusOk(subscriptions));
      const subscription = subscriptionsBody.data;
      const cap =
        subscription?.planId === undefined ? undefined : PLAN_MONTHLY_CREDITS[subscription.planId];
      const remaining = creditsBody.credits?.monthlyCredits;
      if (
        subscription?.status !== "active" ||
        remaining === undefined ||
        cap === undefined ||
        cap <= 0
      ) {
        return null;
      }
      const resetsAt = subscription.currentPeriodEnd
        ? DateTime.make(subscription.currentPeriodEnd)
        : Option.none();
      return {
        id: "monthly",
        kind: "monthly" as const,
        label: "Monthly credits",
        usedPercent: clampPercent(((cap - Math.max(0, remaining)) / cap) * 100),
        ...(Option.isSome(resetsAt) ? { resetsAt: DateTime.formatIso(resetsAt.value) } : {}),
      } satisfies ServerProviderUsageWindow;
    }).pipe(Effect.orElseSucceed(() => null));

    return [fiveHour, weekly, monthly].filter(
      (window): window is ServerProviderUsageWindow => window !== null,
    );
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => [] as ServerProviderUsageWindow[]),
  );

  const usageLimits: ServerProviderUsageLimits = makeUsageLimits({ checkedAt, windows });
  if (windows.length === 0) return { userId, usageLimits: probeFailed };
  return { userId, usageLimits: { ...usageLimits, credentialFingerprint: userId } };
});
