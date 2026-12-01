# Product usage data

This fork sends no product usage data. The server has no analytics service, no PostHog client, no
installation or account identifier, and no startup heartbeat. Nothing about your turns, requests,
providers, models, token counts, devices or accounts leaves the machine, and there is no opt-out
to configure because there is nothing to opt out of.

## Agent feedback

Agent feedback still works, but a report is only stored on your machine. Choose a mode in
**Agent feedback** in **Settings > Labs**:

- **Off**, the default: agents do not see the feedback tools, and `t3 feedback` stops with a
  message pointing to Labs.
- **When I ask**: agents prepare a report only when you ask them to, about anything in T3 Code.
- **Automatic**: agents also prepare reports on their own when they hit a problem.

When you ask your agent for a report, in either mode, T3 Code shows it in the thread as a card
with exactly what the report holds, and keeps it only if you press **Send**. The agent carries on
without waiting and never learns your answer. The card stays open until you answer it, even after
the turn ends or the server restarts; **Don't send** discards it, and the agent is told not to send
it another way. Only someone who can run agents on that machine can answer the card; people on a
guest link cannot.

Each report has the kind of problem, the T3 tool or command it concerns (or `general`), and up to
300 characters each of expected behavior, actual behavior, and workaround, written by the agent,
which is told not to quote your messages or code. The agent also says how many recent turns the
problem spans. A report you approved carries an outline of those turns, and of at least the last 5,
from when the agent asked: who spoke, how long each message was, and which tools ran, whether they
worked, and how long they took. The outline has no text. Turn on **Include the conversation** in
the card to attach the text of your messages and the agent's replies in the turns the problem
spans, up to 1,000 characters per message and 16 KB in all, oldest text dropped first; the card
shows that text before you keep it. To change a report, such as the turns it covers, ask the agent
in the chat: it shows a new card, and you can decline the old one. Tool inputs and outputs, files,
and attachments are never stored in a report. An agent can show you at most 3 report cards and
store 3 reports on its own per turn, and `t3 feedback` can store at most 10 an hour.

Before anything is saved, T3 Code removes file paths (when text mentions one, the rest of that line
goes with it), your user name, machine name, project title, branch, and git remote, and anything
that looks like a key, token, email address, or URL with a password. It cannot recognise your code
or a name written in a sentence, so only include the conversation when it holds nothing you would
not keep. Reports also name the provider and the model. No thread IDs or project IDs are stored.

Reports stay in the server's `agent_feedback` table. A declined report is not saved at all; its
card keeps only what the report would have held without the conversation. `t3 feedback list` shows
recent reports, the thread each came from, and a line for each outline; `t3 feedback list --json`
shows exactly what each one holds. Delete the rows, or the database, to remove them.

## Relay connection diagnostics

Relay connection traces are separate from product usage data and go to Axiom only when this build
is configured for them. This fork's builds are not, so nothing is sent. Turning them off stays
possible the upstream way: `T3CODE_TELEMETRY_ENABLED=false` in the server's environment, or a
[managed policy](./managed-policy.md#other-capabilities) with `telemetry: false`. Relay tracing also
stops when `T3CODE_OTEL_SDK_DISABLED` or `OTEL_SDK_DISABLED` turns OpenTelemetry export off.

The web app in a browser sends its own relay traces when its build has tracing configured, so a
build made from this fork does not, whatever environment variables the server runs with. Browser
and mobile clients are not covered by the server's managed policy.

## Mobile app diagnostics

The iOS and Android app is a separate build. If you build it from this fork, its crash reporting
and relay tracing follow that build's own configuration; the server's settings do not change them.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the T3 Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This is separate from
product usage data. To stop publishing, turn it off under **Settings > Sharing & access** on the
host. Turning off notifications on a phone controls that phone's alerts, not the host's publishing
setting.

## Export diagnostics to your own receiver

To send traces, metrics, or logs to an OpenTelemetry receiver, open
**Settings > Maintenance > Diagnostics**, select an environment, and enter each signal's OTLP HTTP
endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then
restart that environment's server. The receiver must be reachable from the server's machine.
**Test** sends an empty export from the server to check an endpoint before or after you save it;
saved endpoints are checked when the section opens. Checks send authentication headers only to
the signal's currently running endpoint and do not follow redirects. To check a new endpoint
that requires authentication, save it and restart the server first.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override the saved
settings. An overridden signal shows **Set by environment** and names the variable that set it, and its
**Test** checks the running endpoint instead of the field. For endpoints saved here or set with `T3CODE_OTLP_*_URL`, set `T3CODE_OTLP_HEADERS` for
receivers that need authentication and `T3CODE_OTLP_PROTOCOL=http/protobuf` for receivers that do
not accept JSON. An endpoint set with `OTEL_EXPORTER_OTLP_*` takes its headers and protocol from
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_PROTOCOL` instead.
