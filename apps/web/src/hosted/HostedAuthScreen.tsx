import { type ReactNode, useState } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { SegmentedControl } from "../components/ui/segmented-control.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import type { HostedClient, HostedSessionResponse } from "./client.ts";
import { useHostedAction } from "./context.tsx";

const setupSteps = ["Create workspace", "Connect model & repo", "Run first task"];

export function HostedEntry({ children }: { children: ReactNode }) {
  return (
    <main className="sf-page sf-hosted-entry">
      <header className="sf-hosted-entry__brand">
        <span aria-hidden="true">◆</span> Factory
      </header>
      {/* biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. */}
      <ol className="sf-hosted-entry__steps" aria-label="Setup steps" role="list">
        {setupSteps.map((step, index) => (
          <li key={step} aria-current={index === 0 ? "step" : undefined}>
            <span aria-hidden="true">{index + 1}.</span> {step}
          </li>
        ))}
      </ol>
      {children}
    </main>
  );
}

export default function HostedAuthScreen({
  client,
  providers,
  onSignedIn,
}: {
  client: HostedClient;
  providers: HostedSessionResponse["ssoProviders"];
  onSignedIn: () => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [passwordAttempt, setPasswordAttempt] = useState(0);
  const action = useHostedAction();
  const registering = mode === "register";
  return (
    <HostedEntry>
      <Card className="sf-card">
        <CardHeader>
          <h1 className="ui-crd__title">
            {registering ? "Create an account" : "Sign in to Factory"}
          </h1>
          <p className="ui-crd__desc">Set up a workspace or open one you already use.</p>
        </CardHeader>
        <CardContent>
          <SegmentedControl
            aria-label="Account action"
            value={mode}
            options={[
              { value: "login", label: "Sign in" },
              { value: "register", label: "Create account" },
            ]}
            onChange={(next) => {
              if (action.busy) return;
              setMode(next);
              action.clearError();
            }}
          />
          <form
            className="sf-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (action.busy) return;
              const form = e.currentTarget;
              const fields = new FormData(form);
              const body = {
                email: String(fields.get("email")).trim(),
                password: String(fields.get("password")),
              };
              const name = String(fields.get("name") ?? "").trim();
              setPasswordAttempt((count) => count + 1);
              void action.run(async () => {
                if (registering) await client.register({ ...body, name });
                else await client.login(body);
                onSignedIn();
              });
            }}
          >
            {registering && (
              <TextField
                label="Name"
                name="name"
                autoComplete="name"
                disabled={action.busy}
                required
              />
            )}
            <TextField
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              disabled={action.busy}
              required
            />
            <TextField
              key={`${mode}-${passwordAttempt}`}
              label="Password"
              name="password"
              type="password"
              autoComplete={registering ? "new-password" : "current-password"}
              minLength={8}
              disabled={action.busy}
              required
            />
            {action.error && (
              <p className="sf-hosted-error" role="alert">
                {action.error}
              </p>
            )}
            <Button variant="primary" type="submit" disabled={action.busy}>
              {registering ? "Create account" : "Sign in"}
            </Button>
          </form>
          {providers.length > 0 && (
            <section className="sf-hosted-entry__sso" aria-label="Single sign-on">
              <p>Or use single sign-on</p>
              {providers.map((provider) => (
                <a key={provider.id} className="sf-linkbutton" href={provider.startUrl}>
                  Continue with {provider.label}
                </a>
              ))}
            </section>
          )}
        </CardContent>
      </Card>
    </HostedEntry>
  );
}
