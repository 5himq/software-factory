/**
 * Slim full-width onboarding status banner (modeled on the Agentrail top status strip):
 * shows exact remaining setup steps and one high-contrast primary action to finish setup.
 */
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { setupBannerSummary } from "@/model/setup";
import { useHostedWorkspace } from "./context.tsx";

export function OnboardingBanner() {
  const { workspace } = useHostedWorkspace();
  const [dismissed, setDismissed] = useState(false);
  const summary = setupBannerSummary(workspace);
  if (dismissed || !summary) return null;

  return (
    <aside className="sf-topbanner" aria-label="Workspace onboarding" role="status">
      <div className="sf-topbanner__inner">
        <span className="sf-topbanner__icon" aria-hidden="true">
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" />
            <path d="M8 5v3.5M8 11h.01" strokeLinecap="round" />
          </svg>
        </span>
        <strong className="sf-topbanner__head">{summary.headline}</strong>
        <span className="sf-topbanner__detail">{summary.detail}</span>
        <Link className="sf-topbanner__cta" to="/setup">
          {summary.cta} →
        </Link>
      </div>
      <button
        type="button"
        className="sf-topbanner__dismiss"
        aria-label="Dismiss setup banner"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </aside>
  );
}
