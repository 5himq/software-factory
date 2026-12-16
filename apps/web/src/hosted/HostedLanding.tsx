import { AgentRailLogo } from "../components/brand.tsx";
import { landingActions, landingHero, landingInstalls } from "./landing.ts";
import "./hosted.css";

/**
 * The logged-out landing at /, mirroring the static markup that ships in index.html so signed-out
 * visitors keep the same content after React mounts. The sign-in action opens the hosted auth
 * screen in place instead of navigating.
 */
export default function HostedLanding({ onSignIn }: { onSignIn: () => void }) {
  return (
    <main className="sf-page sf-hosted-landing">
      <header className="sf-hosted-landing__brand">
        <AgentRailLogo height={26} />
        <span className="sf-sr">AgentRail </span>
        <span className="sf-brand__product">Factory</span>
      </header>
      <section className="sf-hosted-landing__hero">
        <h1>Software Factory</h1>
        <p>{landingHero}</p>
      </section>
      <nav aria-label="Get started" className="sf-hosted-landing__actions">
        {landingActions.map((action) => {
          const secondary = action.kind === "signin" || action.label !== landingActions[0].label;
          return (
            <a
              key={action.label}
              className={secondary ? "sf-hosted-landing__secondary" : "sf-linkbutton"}
              href={action.href}
              rel={action.kind === "signin" ? "nofollow" : undefined}
              onClick={
                action.kind === "signin"
                  ? (event) => {
                      event.preventDefault();
                      onSignIn();
                    }
                  : undefined
              }
            >
              {action.label}
            </a>
          );
        })}
      </nav>
      <section className="sf-hosted-landing__installs">
        <h2>Install</h2>
        <dl className="sf-hosted-landing__install-list">
          {landingInstalls.map(({ label, command }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <code>{command}</code>
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </main>
  );
}
